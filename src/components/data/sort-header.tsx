import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import Link from "next/link";

import { TableHead } from "@/components/ui/table";
import { listHref, type ListConfig, type ListParams } from "@/lib/list-params";
import { cn } from "@/lib/utils";

/** Column header that sorts by `field`: first click ascending, second descending. */
export function SortHeader({
  label,
  field,
  basePath,
  params,
  config,
  className,
}: {
  label: string;
  field: string;
  basePath: string;
  params: ListParams;
  config: ListConfig;
  className?: string;
}) {
  const active = params.sort === field;
  const nextDir = active && params.dir === "asc" ? "desc" : "asc";
  const Icon = !active ? ChevronsUpDown : params.dir === "asc" ? ArrowUp : ArrowDown;

  return (
    <TableHead className={className} aria-sort={active ? (params.dir === "asc" ? "ascending" : "descending") : "none"}>
      <Link
        href={listHref(basePath, params, config, { sort: field, dir: nextDir, page: 1 })}
        className={cn("-mx-1 inline-flex items-center gap-1 rounded px-1 py-1 hover:text-foreground", active ? "text-foreground" : "text-muted-foreground")}
      >
        {label}
        <Icon className={cn("size-3.5", !active && "opacity-50")} aria-hidden />
      </Link>
    </TableHead>
  );
}
