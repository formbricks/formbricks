import type { TTopicDraftReview } from "./draft-contract";

type DraftAttempt = {
  draft: Pick<TTopicDraftReview["draft"], "id">;
  job: Pick<TTopicDraftReview["job"], "id">;
};

export class TopicDraftAttempts {
  private readonly attempts = new Map<string, string>();

  receipt(key: string): string {
    let id = this.attempts.get(key);
    if (!id) {
      id = crypto.randomUUID();
      this.attempts.set(key, id);
    }
    return id;
  }

  decision(action: "apply" | "discard", review: DraftAttempt): string {
    const key =
      action === "apply" ? `apply:${review.draft.id}:${review.job.id}` : `discard:${review.draft.id}`;
    return this.receipt(key);
  }
}
