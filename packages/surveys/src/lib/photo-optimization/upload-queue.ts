import type { TFileUploadRetryState } from "@formbricks/types/storage";
import { PHOTO_LIMITS } from "./limits";

export type UploadJob = { id: number; name: string; state: "pending" | "failed"; error?: unknown };
type RetainedJob = UploadJob & {
  file: File;
  prepared?: File;
  bytes: number;
  bounded: boolean;
  uploadAbort?: AbortController;
  retry: TFileUploadRetryState;
};
let retainedBytes = 0;

/** Retain failed files in memory only. Successful files release their slot immediately. */
export class FileUploadQueue {
  private readonly jobs = new Map<number, RetainedJob>();
  private readonly abort = new AbortController();
  private nextId = 0;
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly callbacks: {
      prepare(file: File, signal: AbortSignal): Promise<File>;
      upload(
        file: File,
        originalName: string,
        signal: AbortSignal,
        retry: TFileUploadRetryState
      ): Promise<string>;
      success(url: string, name: string): void;
      change(jobs: UploadJob[]): void;
    }
  ) {}

  get names(): string[] {
    return [...this.jobs.values()].map((job) => job.name);
  }
  get size(): number {
    return this.jobs.size;
  }
  async settle(): Promise<boolean> {
    await Promise.all([...this.pending]);
    return !this.abort.signal.aborted && this.jobs.size === 0;
  }

  add(file: File, bounded = false): boolean {
    if (
      this.abort.signal.aborted ||
      this.size >= PHOTO_LIMITS.pendingFiles ||
      (bounded &&
        (file.size > PHOTO_LIMITS.sourceBytes || retainedBytes + file.size > PHOTO_LIMITS.pendingBytes))
    )
      return false;
    const job: RetainedJob = {
      id: this.nextId++,
      name: file.name,
      file,
      bytes: bounded ? file.size : 0,
      bounded,
      state: "pending",
      retry: {},
    };
    retainedBytes += job.bytes;
    this.jobs.set(job.id, job);
    this.schedule(job);
    return true;
  }

  retry(id: number): void {
    const job = this.jobs.get(id);
    if (job?.state !== "failed") return;
    job.state = "pending";
    job.error = undefined;
    this.schedule(job);
  }

  remove(id: number): void {
    const job = this.jobs.get(id);
    if (!job) return;
    job.uploadAbort?.abort();
    retainedBytes -= job.bytes;
    this.jobs.delete(id);
    this.emit();
  }

  dispose(): void {
    this.abort.abort();
    for (const job of this.jobs.values()) {
      job.uploadAbort?.abort();
      retainedBytes -= job.bytes;
    }
    this.jobs.clear();
  }

  private emit(): void {
    if (!this.abort.signal.aborted)
      this.callbacks.change(
        [...this.jobs.values()].map(({ id, name, state, error }) => ({ id, name, state, error }))
      );
  }

  /** Bound the whole signing/storage attempt, including callbacks that ignore cancellation. */
  private async upload(job: RetainedJob, file: File): Promise<string> {
    const controller = new AbortController();
    job.uploadAbort = controller;
    try {
      return await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => controller.abort(new Error("upload_timeout")),
          PHOTO_LIMITS.uploadTimeoutMs
        );
        const cleanup = () => {
          clearTimeout(timer);
          controller.signal.removeEventListener("abort", abort);
        };
        const abort = () => {
          cleanup();
          reject(controller.signal.reason);
        };
        controller.signal.addEventListener("abort", abort, { once: true });
        void Promise.resolve()
          .then(() => {
            if (controller.signal.aborted) throw controller.signal.reason;
            return this.callbacks.upload(file, job.name, controller.signal, job.retry);
          })
          .then(
            (url) => {
              cleanup();
              resolve(url);
            },
            (error: unknown) => {
              cleanup();
              reject(error);
            }
          );
      });
    } finally {
      if (job.uploadAbort === controller) job.uploadAbort = undefined;
    }
  }

  private schedule(job: RetainedJob): void {
    this.emit();
    const run = async () => {
      if (this.abort.signal.aborted || !this.jobs.has(job.id)) return;
      try {
        if (!job.prepared) {
          const prepared = await this.callbacks.prepare(job.file, this.abort.signal);
          if (this.abort.signal.aborted || !this.jobs.has(job.id)) return;
          // Replace the original reference, retaining only the prepared bytes for a network retry.
          const bytes = job.bounded ? prepared.size : 0;
          if (retainedBytes - job.bytes + bytes > PHOTO_LIMITS.pendingBytes)
            throw new Error("upload_queue_full");
          retainedBytes += bytes - job.bytes;
          job.bytes = bytes;
          job.prepared = prepared;
          job.file = prepared;
        }
        const url = await this.upload(job, job.prepared);
        if (this.abort.signal.aborted || !this.jobs.has(job.id)) return;
        this.callbacks.success(url, job.name);
        this.remove(job.id);
      } catch (error) {
        if (this.abort.signal.aborted || !this.jobs.has(job.id)) return;
        job.state = "failed";
        job.error = error;
        this.emit();
      }
    };
    const pending = run();
    this.pending.add(pending);
    void pending.finally(() => this.pending.delete(pending));
  }
}
