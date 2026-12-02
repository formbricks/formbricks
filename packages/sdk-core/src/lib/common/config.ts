import { sendToShell } from "@/bridge/host";
import type { TConfig, TConfigUpdateInput } from "@/types/config";

/**
 * The saved data. The shell owns the storage key and hands its value over once, as `start.saved`; after
 * that every change goes out as `storage.save` / `storage.remove`, in order (ENG-7623 #4). The old JS Core
 * read and wrote `localStorage` itself.
 */
export class Config {
  private static instance: Config | null = null;
  private config: TConfig | null = null;

  private constructor() {}

  static getInstance(): Config {
    Config.instance ??= new Config();
    return Config.instance;
  }

  /**
   * Loads what the shell saved. Like the old JS Core, the JSON is not checked here; a value that isn't
   * JSON means there is nothing saved.
   */
  public loadSaved(saved: string | null): void {
    if (!saved) return;
    try {
      this.config = JSON.parse(saved) as TConfig;
    } catch {
      this.config = null;
    }
  }

  public update(newConfig: TConfigUpdateInput): void {
    this.config = {
      ...this.config,
      ...newConfig,
      status: {
        value: newConfig.status?.value ?? "success",
        expiresAt: newConfig.status?.expiresAt ?? null,
      },
    };

    this.saveToStorage();
  }

  public get(): TConfig {
    if (!this.config) {
      throw new Error("config is null, maybe the init function was not called?");
    }
    return this.config;
  }

  /** The loaded config as it is, or `null`: for the upgrade of an older saved shape. */
  public peek(): TConfig | null {
    return this.config;
  }

  private saveToStorage(): void {
    sendToShell({ type: "storage.save", value: JSON.stringify(this.config) });
  }

  public resetConfig(): void {
    this.config = null;
    sendToShell({ type: "storage.remove" });
  }
}
