import { sendToShell } from "@/bridge/host";
import { keepUnknownFields } from "@/lib/common/saved-data";
import type { TConfig, TConfigUpdateInput, TUserState } from "@/types/config";

/**
 * The saved data. The shell owns the storage key and hands its value over once, as `start.saved`; after
 * that every change goes out as `storage.save` / `storage.remove`, in order (ENG-7623 #4). The old JS Core
 * read and wrote `localStorage` itself.
 */
export class Config {
  private static instance: Config | null = null;
  private config: TConfig | null = null;
  /** The value last loaded or saved, with the fields a newer SDK Core wrote that this one doesn't know. */
  private saved: unknown = null;

  private constructor() {}

  static getInstance(): Config {
    Config.instance ??= new Config();
    return Config.instance;
  }

  /**
   * Loads what the shell saved. A value that isn't a JSON object means there is nothing saved; whether an
   * object has the parts setup reads is setup's to check.
   */
  public loadSaved(saved: string | null): void {
    if (!saved) return;
    try {
      const parsed: unknown = JSON.parse(saved);
      const isObject = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
      this.saved = isObject ? parsed : null;
      this.config = isObject ? (parsed as TConfig) : null;
    } catch {
      this.config = null;
    }
  }

  /**
   * Adopts the user part of the Old SDK data (spec section 4) when nothing was saved. Held in memory only:
   * the first setup saves it with its workspace, and the shell writes its migration marker on that first
   * `storage.save`. If the app stops before then, the next start hands the Old SDK data over again.
   */
  public loadOldSdkUser(user: TUserState): void {
    if (this.config) return;
    // Like a saved error state, this holds part of the saved data only; setup completes it.
    const partial: Partial<TConfig> = { user, status: { value: "success", expiresAt: null } };
    this.config = partial as TConfig;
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

  /**
   * Saves a failed first setup's error state straight to the shell, like the old JS Core wrote it straight
   * to `localStorage`: the config in memory stays as it is, so this run is not set up, and the next start
   * reads the error state.
   */
  public saveErrorState(errorConfig: Partial<TConfig>): void {
    this.saved = errorConfig;
    sendToShell({ type: "storage.save", value: JSON.stringify(errorConfig) });
  }

  /** Whether the shell holds an error state: loaded at start, or saved by this run's failed first setup. */
  public hasSavedErrorState(): boolean {
    return (this.saved as Partial<TConfig> | null)?.status?.value === "error";
  }

  /** The loaded config as it is, or `null`: for the upgrade of an older saved shape. */
  public peek(): TConfig | null {
    return this.config;
  }

  private saveToStorage(): void {
    // Saved data only gains fields: what this copy doesn't know goes back out unchanged.
    this.saved = keepUnknownFields(this.saved, this.config);
    sendToShell({ type: "storage.save", value: JSON.stringify(this.saved) });
  }

  public resetConfig(): void {
    this.config = null;
    this.saved = null;
    sendToShell({ type: "storage.remove" });
  }
}
