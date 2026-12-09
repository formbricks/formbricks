"use client";

import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";

type TEditorMenuBarBack = { onClick: () => void } | { href: string };

interface EditorMenuBarProps {
  /** Without it there is no Back button (the survey editor in CX mode). */
  back?: TEditorMenuBarBack;
  /** Bold before the name, e.g. the workspace's name or "Brand kits". */
  prefix: string;
  /** The name, renamed in place. */
  nameInputProps: ComponentProps<typeof Input>;
  /** After the name, e.g. the survey's Collaborate button. */
  afterName?: ReactNode;
  /** The actions on the right, e.g. Save. */
  children?: ReactNode;
}

/**
 * The survey editor's top bar: Back, "<prefix> /", the name to rename in place, and the editor's actions on the
 * right. Shared with the brand kit editor.
 */
export const EditorMenuBar = ({
  back,
  prefix,
  nameInputProps,
  afterName,
  children,
}: Readonly<EditorMenuBarProps>) => {
  const { t } = useTranslation();
  const { className: nameClassName, ...inputProps } = nameInputProps;
  return (
    <div className="border-b border-slate-200 bg-white px-5 py-2.5 sm:flex sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-3">
      <div className="flex h-full min-w-0 flex-wrap items-center gap-2 whitespace-nowrap">
        {back &&
          ("href" in back ? (
            <Button size="sm" variant="secondary" className="h-full" asChild>
              <Link href={back.href}>
                <ArrowLeftIcon />
                {t("common.back")}
              </Link>
            </Button>
          ) : (
            <Button size="sm" variant="secondary" className="h-full" onClick={back.onClick}>
              <ArrowLeftIcon />
              {t("common.back")}
            </Button>
          ))}
        <p className="hidden pl-4 font-semibold md:block">{prefix} / </p>
        <Input
          {...inputProps}
          className={cn("h-8 w-72 border-white py-0 hover:border-slate-200", nameClassName)}
        />
        {afterName}
      </div>

      <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2 sm:ms-auto sm:mt-0">{children}</div>
    </div>
  );
};
