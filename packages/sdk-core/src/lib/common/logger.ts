import { sendToShell } from "@/bridge/host";
import { type TLogLevel } from "@/bridge/types";

// Most severe first: a configured level lets through itself and everything before it.
const LEVELS: readonly TLogLevel[] = ["error", "warn", "info", "debug"];

interface LoggerConfig {
  logLevel?: TLogLevel;
}

/**
 * Sends log lines to the shell, which writes them. `start.logLevel` decides which lines are skipped
 * (ENG-7623 #11); the old JS Core logger had only `debug` and `error` and wrote to `console` itself.
 */
export class Logger {
  private static instance: Logger | undefined;
  private logLevel: TLogLevel = "error";

  static getInstance(): Logger {
    Logger.instance ??= new Logger();
    return Logger.instance;
  }

  configure(config: LoggerConfig): void {
    if (config.logLevel !== undefined) {
      this.logLevel = config.logLevel;
    }
  }

  private logger(message: string, level: TLogLevel): void {
    if (LEVELS.indexOf(level) > LEVELS.indexOf(this.logLevel)) return;
    sendToShell({ type: "log", level, message });
  }

  debug(message: string): void {
    this.logger(message, "debug");
  }

  info(message: string): void {
    this.logger(message, "info");
  }

  warn(message: string): void {
    this.logger(message, "warn");
  }

  error(message: string): void {
    this.logger(message, "error");
  }
}
