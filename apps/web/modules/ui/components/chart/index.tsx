"use client";

import * as React from "react";
import * as RechartsPrimitive from "recharts";
import { ResponsiveContainer, Tooltip } from "recharts";
import { cn } from "@/lib/cn";
import { useCspNonce } from "@/lib/csp/nonce";

// Format: { THEME_NAME: CSS_VARIABLE }
const THEMES = { light: "", dark: ".dark" } as const;

export type ChartConfig = {
  [k in string]: {
    label?: React.ReactNode;
    icon?: React.ComponentType;
  } & ({ color?: string; theme?: never } | { color?: never; theme: Record<keyof typeof THEMES, string> });
};

type ChartContextProps = {
  config: ChartConfig;
};

const ChartContext = React.createContext<ChartContextProps | null>(null);

function useChart() {
  const context = React.useContext(ChartContext);

  if (!context) {
    throw new Error("useChart must be used within a <ChartContainer />");
  }

  return context;
}

const ChartContainer = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    readonly config: ChartConfig;
    readonly children: React.ComponentProps<typeof ResponsiveContainer>["children"];
  }
>(({ id, className, children, config, ...props }, ref) => {
  const uniqueId = React.useId();
  // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty id falls back to the generated one
  const chartId = `chart-${id || uniqueId.replaceAll(":", "")}`;
  const contextValue = React.useMemo(() => ({ config }), [config]);

  return (
    <ChartContext.Provider value={contextValue}>
      <div
        data-chart={chartId}
        ref={ref}
        className={cn(
          "[&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border flex aspect-video justify-center text-xs [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-hidden [&_.recharts-sector]:outline-hidden [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-surface]:outline-hidden",
          className
        )}
        {...props}>
        <ChartStyle id={chartId} config={config} />
        <ResponsiveContainer>{children}</ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
});
ChartContainer.displayName = "ChartContainer";

const ChartTooltip = Tooltip;

const ChartTooltipContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<typeof Tooltip> &
    React.ComponentProps<"div"> & {
      readonly active?: boolean;
      readonly payload?: unknown[];
      readonly label?: string;
      readonly labelFormatter?: (value: unknown, payload: unknown[]) => React.ReactNode;
      readonly labelClassName?: string;
      readonly formatter?: (
        value: unknown,
        name: string,
        item: unknown,
        index: number,
        payload: unknown[]
      ) => React.ReactNode;
      readonly hideLabel?: boolean;
      readonly hideIndicator?: boolean;
      readonly indicator?: "line" | "dot" | "dashed";
      readonly nameKey?: string;
      readonly labelKey?: string;
    }
>(
  (
    {
      active,
      payload,
      className,
      indicator = "dot",
      hideLabel = false,
      hideIndicator = false,
      label,
      labelFormatter,
      labelClassName,
      formatter,
      color,
      nameKey,
      labelKey,
    },
    ref
  ) => {
    const { config } = useChart();

    const tooltipLabel = React.useMemo(() => {
      if (hideLabel || !payload?.length) {
        return null;
      }

      const [item] = payload;
      const { dataKey, name } = item as { dataKey?: string; name?: string };
      // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty key falls back to the next one
      const key = labelKey || dataKey || name || "value";
      const itemConfig = getPayloadConfigFromPayload(config, item, key);
      const value =
        // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty configured label falls back to the raw one
        !labelKey && typeof label === "string" ? config[label]?.label || label : itemConfig?.label;

      if (labelFormatter) {
        return <div className={cn("font-medium", labelClassName)}>{labelFormatter(value, payload)}</div>;
      }

      if (!value) {
        return null;
      }

      return <div className={cn("font-medium", labelClassName)}>{value}</div>;
    }, [label, labelFormatter, payload, hideLabel, labelClassName, config, labelKey]);

    if (!active || !payload?.length) {
      return null;
    }

    const nestLabel = payload.length === 1 && indicator !== "dot";
    const payloadArray: unknown[] = Array.isArray(payload) ? payload : [];

    return (
      <div
        ref={ref}
        className={cn(
          "border-border/50 grid min-w-32 items-start gap-1.5 rounded-lg border bg-white px-2.5 py-1.5 text-xs shadow-xl dark:bg-gray-950",
          className
        )}>
        {!nestLabel && tooltipLabel}
        <div className="grid gap-1.5">
          {payloadArray.map((item, index) => {
            const itemObj = item as {
              dataKey?: string;
              name?: string;
              value?: number;
              payload?: { fill?: string };
            };
            // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty key falls back to the next one
            const key = nameKey || itemObj.name || itemObj.dataKey || "value";
            const itemConfig = getPayloadConfigFromPayload(config, item, key);
            // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty color falls back to the next one
            const indicatorColor = color || itemObj.payload?.fill || (item as { color?: string }).color;

            return (
              <div
                key={itemObj.dataKey}
                className={cn(
                  "[&>svg]:text-muted-foreground flex w-full items-stretch gap-2 [&>svg]:h-2.5 [&>svg]:w-2.5",
                  indicator === "dot" && "items-center"
                )}>
                {formatter && itemObj?.value !== undefined && itemObj.name ? (
                  formatter(itemObj.value, itemObj.name, item, index, payloadArray)
                ) : (
                  <>
                    {itemConfig?.icon ? (
                      <itemConfig.icon />
                    ) : (
                      !hideIndicator && (
                        <div
                          className={cn("shrink-0 rounded-[2px] border-(--color-border) bg-(--color-bg)", {
                            "h-2.5 w-2.5": indicator === "dot",
                            "w-1": indicator === "line",
                            "w-0 border-[1.5px] border-dashed bg-transparent": indicator === "dashed",
                            "my-0.5": nestLabel && indicator === "dashed",
                          })}
                          style={
                            {
                              "--color-bg": indicatorColor,
                              "--color-border": indicatorColor,
                            } as React.CSSProperties
                          }
                        />
                      )
                    )}
                    <div
                      className={cn(
                        "flex flex-1 justify-between gap-4 leading-none",
                        nestLabel ? "items-end" : "items-center"
                      )}>
                      <div className="grid gap-1.5">
                        {nestLabel ? tooltipLabel : null}
                        {/* eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty configured label falls back to the name */}
                        <span className="text-muted-foreground">{itemConfig?.label || itemObj.name}</span>
                      </div>
                      {itemObj.value !== undefined && (
                        <span className="text-foreground font-mono font-medium tabular-nums">
                          {itemObj.value.toLocaleString()}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }
);
ChartTooltipContent.displayName = "ChartTooltip";

const ChartLegend = RechartsPrimitive.Legend;

const ChartLegendContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<"div"> & {
    readonly payload?: unknown[];
    readonly verticalAlign?: "top" | "bottom" | "middle";
    readonly hideIcon?: boolean;
    readonly nameKey?: string;
    /** Draws an entry's label, for entries that do something: a button in place of the plain name. */
    readonly renderLabel?: (dataKey: string, label: string) => React.ReactNode;
  }
>(({ className, hideIcon = false, payload, verticalAlign = "bottom", nameKey, renderLabel }, ref) => {
  const { config } = useChart();

  if (!payload?.length) {
    return null;
  }

  return (
    <div
      ref={ref}
      className={cn(
        "flex items-center justify-center gap-4",
        verticalAlign === "top" ? "pb-3" : "pt-3",
        className
      )}>
      {payload.map((item) => {
        const itemObj = item as { dataKey?: string; value?: unknown; color?: string };
        // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty key falls back to the next one
        const key = nameKey || itemObj.dataKey || "value";
        const itemConfig = getPayloadConfigFromPayload(config, item, key);

        return (
          <div
            key={String(itemObj.value)}
            className={cn("[&>svg]:text-muted-foreground flex items-center gap-1.5 [&>svg]:h-3 [&>svg]:w-3")}>
            {itemConfig?.icon && !hideIcon ? (
              <itemConfig.icon />
            ) : (
              <div
                className="size-2 shrink-0 rounded-[2px]"
                style={{
                  backgroundColor: itemObj.color,
                }}
              />
            )}
            {renderLabel && typeof itemConfig?.label === "string"
              ? renderLabel(key, itemConfig.label)
              : itemConfig?.label}
          </div>
        );
      })}
    </div>
  );
});
ChartLegendContent.displayName = "ChartLegend";

// Helper to extract item config from a payload.
function getPayloadConfigFromPayload(config: ChartConfig, payload: unknown, key: string) {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }

  const payloadPayload =
    "payload" in payload && typeof (payload as { payload?: unknown }).payload === "object" && payload !== null
      ? (payload as { payload: Record<string, unknown> }).payload
      : undefined;

  let configLabelKey: string = key;

  if (key in payload && typeof (payload as Record<string, unknown>)[key] === "string") {
    configLabelKey = (payload as Record<string, unknown>)[key] as string;
  } else if (payloadPayload && key in payloadPayload && typeof payloadPayload[key] === "string") {
    configLabelKey = payloadPayload[key];
  }

  return configLabelKey in config ? config[configLabelKey] : config[key];
}

const ChartStyle = ({ id, config }: Readonly<{ id: string; config: ChartConfig }>) => {
  // The page's CSP applies a <style> element only with its nonce.
  const nonce = useCspNonce();
  const colorConfig = Object.entries(config).filter(([, c]) => Boolean(c.theme) || Boolean(c.color));

  if (!colorConfig.length) {
    return null;
  }

  // Colours are fixed palette constants and keys are Cube result column names (measure keys must be in the
  // result rows), so no user text reaches this CSS. The <style> carries the request's nonce.
  // nosemgrep: javascript.react.dangerouslysetinnerhtml
  return (
    <style
      nonce={nonce}
      dangerouslySetInnerHTML={{
        __html: Object.entries(THEMES)
          .map(
            ([theme, prefix]) => `
${prefix} [data-chart=${id}] {
${colorConfig
  .map(([key, itemConfig]) => {
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty theme color falls back to the plain one
    const color = itemConfig.theme?.[theme as keyof typeof itemConfig.theme] || itemConfig.color;
    return color ? `  --color-${key}: ${color};` : null;
  })
  .join("\n")}
}
`
          )
          .join("\n"),
      }}
    />
  );
};

export { ChartContainer, ChartTooltip, ChartTooltipContent, ChartLegend, ChartLegendContent, ChartStyle };
