import { JS_LOCAL_STORAGE_KEY } from "@/lib/common/constants";
import { wrapThrows } from "@/lib/common/utils";
import type { TConfig, TConfigUpdateInput } from "@/types/config";
import { type Result, err, ok, okVoid } from "@/types/error";

export class Config {
  private static instance: Config | null = null;
  private config: TConfig | null = null;
  /** The JSON last read from or written to storage, so a write that would change nothing is skipped. */
  private saved: string | null = null;

  private constructor() {
    const savedConfig = this.loadFromLocalStorage();

    if (savedConfig.ok) {
      this.config = savedConfig.data;
    }
  }

  static getInstance(): Config {
    Config.instance ??= new Config();
    return Config.instance;
  }

  /**
   * `persist: false` keeps the change in memory, for one made often that can wait (the user state's
   * expiry tick): the next `save()` writes it, at the latest on `pagehide` (ENG-3777).
   */
  public update(newConfig: TConfigUpdateInput, persist = true): void {
    this.config = {
      ...this.config,
      ...newConfig,
      status: {
        value: newConfig.status?.value ?? "success",
        expiresAt: newConfig.status?.expiresAt ?? null,
      },
    };

    if (persist) this.save();
  }

  public get(): TConfig {
    if (!this.config) {
      throw new Error("config is null, maybe the init function was not called?");
    }
    return this.config;
  }

  public loadFromLocalStorage(): Result<TConfig> {
    if (typeof window !== "undefined") {
      const savedConfig = localStorage.getItem(JS_LOCAL_STORAGE_KEY);
      if (savedConfig) {
        this.saved = savedConfig;
        // TODO: validate config
        // This is a hack to get around the fact that we don't have a proper
        // way to validate the config yet.
        const parsedConfig = JSON.parse(savedConfig) as TConfig;
        return ok(parsedConfig);
      }
    }

    return err(new Error("No or invalid config in local storage"));
  }

  /**
   * Writes the config, unless there is none or it equals what this instance last read or wrote. Another
   * tab's write in between is not seen (there is no `storage` listener). A failed write leaves `saved`
   * as it was, so the next call tries again. `force` writes even an unchanged value, for an identity
   * reset another tab may have overwritten.
   */
  public save(force = false): Result<void> {
    const value = JSON.stringify(this.config);
    if (!this.config || (!force && value === this.saved)) return okVoid();
    // A forced write that fails must not look saved, or the next save would skip its retry.
    if (force) this.saved = null;
    return wrapThrows(() => {
      localStorage.setItem(JS_LOCAL_STORAGE_KEY, value);
      this.saved = value;
    })();
  }

  // reset the config

  public resetConfig(): Result<void> {
    this.config = null;
    this.saved = null;

    return wrapThrows(() => {
      localStorage.removeItem(JS_LOCAL_STORAGE_KEY);
    })();
  }
}
