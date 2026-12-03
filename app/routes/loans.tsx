import {
  BanknoteArrowDownIcon,
  CheckIcon,
  EllipsisIcon,
  EyeIcon,
  FileTextIcon,
  HandCoinsIcon,
  LandmarkIcon,
  PlusIcon,
  SettingsIcon,
  ShieldIcon,
  PencilIcon,
  Trash2Icon,
  TrendingUpIcon,
  UploadIcon,
  UserIcon,
} from "lucide-react";
import {
  data,
  Link,
  Outlet,
  useFetcher,
  useLocation,
  useNavigation,
  useSubmit,
} from "react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { listLoans, type LoanTotals } from "~/api/loans";
import { FilterRail, RailFrame } from "~/components/filter-rail";
import {
  DayRangeChip,
  DayRangeFilter,
  ExportMenu,
  FilterBar,
  FilterChip,
  ListingFooter,
  SearchBox,
} from "~/components/listing";
import { drawerParentShouldRevalidate } from "~/components/route-sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import {
  accraDay,
  formatAccraDate,
  formatCount,
  formatPesewas,
} from "~/lib/format";
import {
  LOAN_STATUS_BLURBS,
  LOAN_STATUS_LABELS,
  collateralHeld,
  daysOverdue,
  isOpen,
  isPending,
  type Loan,
  type LoanStatus,
} from "~/lib/loans";
import { isOffice } from "~/lib/auth";
import { requireCounter, withAuth } from "~/lib/session.server";
import { useCurrentUser } from "~/lib/use-current-user";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/loans";

export function meta(_: Route.MetaArgs) {
  return [{ title: "Loans · Yadah Dynamic Enterprise" }];
}

/** What the layout header calls this page. */
export const handle = {
  title: "Loan Management",
};

const PAGE_SIZE = 20;

const STATUSES: LoanStatus[] = [
  "pending",
  "active",
  "arrears",
  "repaid",
  "rejected",
];

const TABS = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "active", label: "Active" },
  { key: "arrears", label: "Arrears" },
  { key: "repaid", label: "Repaid" },
  { key: "rejected", label: "Rejected" },
] as const;
type Tab = (typeof TABS)[number]["key"];

/**
 * Views across the statuses (client decisions, 22 Nov 2026): the loans whose
 * cash collateral the branch still holds, and the loans the office should
 * raise the rate on. Each is set on its own, with the status tab on All.
 */
const VIEWS = ["collateral", "rateDue"] as const;
type View = (typeof VIEWS)[number];

interface Filters {
  status: Tab;
  view: View | "";
  search: string;
  /** Inclusive Accra days on when the loan was applied for. */
  from: string;
  to: string;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function readFilters(url: URL): Filters {
  const statusParam = url.searchParams.get("status") as LoanStatus | null;
  const day = (key: string) => {
    const v = url.searchParams.get(key) ?? "";
    return DAY_RE.test(v) ? v : "";
  };
  const viewParam = url.searchParams.get("view") as View | null;
  return {
    status: statusParam && STATUSES.includes(statusParam) ? statusParam : "all",
    view: viewParam && VIEWS.includes(viewParam) ? viewParam : "",
    search: url.searchParams.get("search")?.trim() ?? "",
    from: day("from"),
    to: day("to"),
  };
}

function queryFor(f: Filters, page = 1): URLSearchParams {
  const p = new URLSearchParams();
  if (f.status !== "all") p.set("status", f.status);
  if (f.view) p.set("view", f.view);
  if (f.search) p.set("search", f.search);
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  if (page > 1) p.set("page", String(page));
  return p;
}

function hrefFor(f: Filters, page = 1): string {
  const s = queryFor(f, page).toString();
  return s ? `/loans?${s}` : "/loans";
}

/**
 * `GET /loans` — the loan book, as a table with its filters in the rail.
 *
 * The per-status counts ride along with the page so the rail can show them.
 * There is no automatic decision anywhere in this module: every pending row is
 * waiting on a person. That is why `Pending` is second in the rail and carries
 * a count — it is a queue, not a status.
 */
export async function loader({ request }: Route.LoaderArgs) {
  await requireCounter(request);
  const url = new URL(request.url);

  const filters = readFilters(url);
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);

  const { data: result, headers } = await withAuth(request, async (token) => {
    // The status counts have to survive the search and the date range, otherwise
    // "Pending 3" contradicts a filtered list showing one row.
    const scope = {
      search: filters.search || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
    };
    // The money cards cover the search and the dates but not the status tab —
    // "Arrears" on the Pending tab would otherwise read GHS 0.
    const [list, whole, ...counts] = await Promise.all([
      listLoans(token, {
        ...scope,
        page,
        limit: PAGE_SIZE,
        status: filters.status === "all" ? undefined : filters.status,
        ...(filters.view === "collateral" ? { collateralHeld: "true" as const } : {}),
        ...(filters.view === "rateDue" ? { rateDue: "true" as const } : {}),
      }),
      listLoans(token, { ...scope, page: 1, limit: 1 }),
      ...STATUSES.map((status) =>
        listLoans(token, { ...scope, page: 1, limit: 1, status }),
      ),
    ]);
    return { list, totals: whole.totals, counts };
  });

  const byStatus = Object.fromEntries(
    STATUSES.map((s, i) => [s, result.counts[i].total]),
  ) as Record<LoanStatus, number>;

  const now = new Date();
  const today = accraDay(now);

  return data(
    {
      filters,
      page,
      total: result.list.total,
      totals: result.totals,
      counts: {
        all: STATUSES.reduce((sum, s) => sum + byStatus[s], 0),
        ...byStatus,
      },
      rows: result.list.items.map((loan) => toRow(loan, today)),
    },
    { headers },
  );
}

/** Opening the "new application" drawer does not re-read the listing. */
export const shouldRevalidate = drawerParentShouldRevalidate;

/* -------------------------------------------------------------------- rows --- */

interface Row {
  id: string;
  /** The loan's account number, or null on loans that predate them. */
  accountNumber: string | null;
  /** The tail of the id, the way it is read out at the counter. */
  customerId: string;
  customerName: string;
  principal: number;
  ratePercent: number;
  durationMonths: number;
  /** True once the rate has climbed the escalation ladder at least once. */
  escalated: boolean;
  /** The rate the office should raise it to, or null when nothing is due. */
  rateDue: number | null;
  /** Cash collateral the branch still holds on it. */
  collateralHeld: number;
  frozen: boolean;
  /** `principal + interestAmount` at the rate in force now. */
  totalDue: number;
  totalRepaid: number;
  remaining: number;
  status: LoanStatus;
  /** The last instalment's due day, absent until the loan is approved. */
  due: string | null;
  /** Whole days past the due date, or null while the loan is not late. */
  overdue: number | null;
  open: boolean;
  pending: boolean;
  /** Whether money went out — decides the delete warning's wording. */
  disbursed: boolean;
}

function toRow(loan: Loan, today: string): Row {
  const dueDay = loan.dueDate ? accraDay(new Date(loan.dueDate)) : null;
  return {
    id: loan.id,
    accountNumber: loan.accountNumber ?? null,
    customerId: loan.customerId,
    customerName: loan.customerName ?? "—",
    principal: loan.principal,
    ratePercent: loan.ratePercent,
    durationMonths: loan.durationMonths,
    escalated: Boolean(loan.escalatedAt),
    rateDue: loan.rateIncreaseDue?.toRatePercent ?? null,
    collateralHeld: collateralHeld(loan),
    frozen: loan.frozen,
    totalDue: loan.totalDue,
    totalRepaid: loan.totalRepaid,
    remaining: loan.remaining,
    status: loan.status,
    due: dueDay,
    overdue: daysOverdue(dueDay, today),
    open: isOpen(loan),
    pending: isPending(loan),
    disbursed: Boolean(loan.disbursedAt),
  };
}

/* ----------------------------------------------------------------- palette --- */

/** The tinted status pill — the app's tones on their subtle steps. */
const PILL: Record<LoanStatus, string> = {
  pending: "bg-info-subtle text-info",
  active: "bg-success-subtle text-success",
  arrears: "bg-danger-subtle text-danger",
  repaid: "bg-muted text-muted-foreground",
  rejected: "bg-muted text-muted-foreground",
};

/* -------------------------------------------------------------------- page --- */

/** The Settings button over the book. Hidden for now; the page still works. */
const SHOW_SETTINGS = false;

/** Shared by each row's Approve and the page that announces the answer. */
const APPROVAL_FETCHER = "loans-approve";
type ApprovalResult = { ok: boolean; message: string };

export default function Loans({ loaderData }: Route.ComponentProps) {
  const { filters, page, total, totals, counts, rows } = loaderData;
  const navigation = useNavigation();
  const submit = useSubmit();
  const { search } = useLocation();
  // The counter takes applications and takes repayments. Downloading the book
  // and setting the rates it lends at are the office's.
  const office = isOffice(useCurrentUser());

  // What an approval from a row menu came back with. Said here, because the
  // row that asked has usually left the list by the time the answer lands.
  const approval = useFetcher<ApprovalResult>({ key: APPROVAL_FETCHER });
  useEffect(() => {
    if (approval.state !== "idle" || !approval.data) return;
    if (approval.data.ok) toast.success(approval.data.message);
    else toast.error(approval.data.message);
  }, [approval.state, approval.data]);

  const busy =
    navigation.state === "loading" &&
    navigation.location?.pathname === "/loans";

  const apply = (patch: Partial<Filters>) =>
    submit(queryFor({ ...filters, ...patch }), {
      replace: true,
      preventScrollReset: true,
    });

  const narrowed = Boolean(filters.search || filters.from || filters.to || filters.view);

  // The status views in the rail, each with its count under the same scope,
  // then the two views across them.
  const sections = [
    {
      label: "Status",
      items: TABS.map((t) => ({
        key: t.key,
        label: t.label,
        count: counts[t.key],
        to: hrefFor({ ...filters, status: t.key as Tab, view: "" }),
      })),
    },
    {
      label: "Needs attention",
      items: [
        {
          key: "rateDue",
          label: "Due for higher rate",
          count: totals.rateIncreaseDueCount,
          to: hrefFor({ ...filters, status: "all", view: "rateDue" }),
        },
        {
          key: "collateral",
          label: "Collateral held",
          count: totals.collateralHeldCount,
          to: hrefFor({ ...filters, status: "all", view: "collateral" }),
        },
      ],
    },
  ];
  const activeKey = filters.view || filters.status;

  const searchBox = (
    <SearchBox
      value={filters.search}
      apply={(next) => apply({ search: next })}
      hidden={{
        status: filters.status === "all" ? "" : filters.status,
        from: filters.from,
        to: filters.to,
      }}
      placeholder="Name or phone"
      label="Search loans"
      busy={busy}
      className="sm:w-full"
    />
  );

  const dayRange = (align: "start" | "end") => (
    <DayRangeFilter
      from={filters.from}
      to={filters.to}
      title="Applied"
      align={align}
      apply={(next) => apply(next)}
    />
  );

  return (
    <RailFrame
      rail={({ horizontal }) =>
        horizontal ? (
          // Under `lg`: the search and the dates on one line, the statuses as a
          // strip under them.
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">{searchBox}</div>
              {dayRange("end")}
            </div>
            <FilterRail
              label="Filter loans by status"
              sections={sections}
              active={activeKey}
              horizontal
            />
          </div>
        ) : (
          <FilterRail
            label="Filter loans by status"
            sections={sections}
            active={activeKey}
            header={searchBox}
            footer={
              <>
                <h3 className="mb-1.5 flex items-center gap-2 px-2 pt-1 text-[11px] font-semibold tracking-[0.18em] text-muted-foreground uppercase">
                  Date applied
                </h3>
                <div className="[&>button]:w-full [&>button]:justify-start">
                  {dayRange("start")}
                </div>
              </>
            }
          />
        )
      }
    >
      <div className="space-y-4 px-4 py-6 sm:px-6">
        <TotalsBand totals={totals} />

        <section className="overflow-hidden rounded-2xl bg-card text-card-foreground">
          {/* The book's own actions sit on the card, over the rows they act on. */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-b border-border px-4 py-3">
            {office && (
              <ExportMenu
                path="/loans/export"
                query={(() => {
                  const p = queryFor(filters);
                  p.delete("page");
                  return p.toString();
                })()}
                total={total}
                noun="loan"
              />
            )}
            {/* Loans made on paper before the system existed, copied in as
                history — one at a time in a drawer, or a sheet at once. */}
            {office && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    <FileTextIcon />
                    Paper loans
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
                  <DropdownMenuItem asChild>
                    <Link to={`/loans/paper${search}`} prefetch="intent" preventScrollReset>
                      <PlusIcon />
                      Add paper loan
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/loans/paper-import">
                      <UploadIcon />
                      Import from spreadsheet
                    </Link>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {/* The rates and limits new lending runs on. A drawer, so the
                book stays underneath while they are changed. Hidden for now
                (29 Sep 2026) — flip SHOW_SETTINGS to bring it back; the drawer
                route itself is still there at /loans/config. */}
            {SHOW_SETTINGS && office && (
              <Button asChild variant="outline" size="sm">
                <Link
                  to={`/loans/config${search}`}
                  prefetch="intent"
                  preventScrollReset
                >
                  <SettingsIcon />
                  Settings
                </Link>
              </Button>
            )}
            <Button asChild size="sm">
              <Link
                to={`/loans/new${search}`}
                prefetch="intent"
                preventScrollReset
              >
                <PlusIcon />
                New application
              </Link>
            </Button>
          </div>

          {narrowed && (
            <FilterBar total={total}>
              {filters.view && (
                <FilterChip
                  onDrop={() => apply({ view: "" })}
                  label={filters.view === "collateral" ? "Collateral held" : "Due for higher rate"}
                />
              )}
              {filters.search && (
                <FilterChip
                  onDrop={() => apply({ search: "" })}
                  label={`“${filters.search}”`}
                />
              )}
              {(filters.from || filters.to) && (
                <DayRangeChip
                  from={filters.from}
                  to={filters.to}
                  onDrop={() => apply({ from: "", to: "" })}
                />
              )}
            </FilterBar>
          )}

          {rows.length === 0 ? (
            <LoansEmpty filters={filters} narrowed={narrowed} />
          ) : (
            <div
              className={cn(
                "overflow-x-auto px-4 transition-opacity sm:px-5",
                busy && "opacity-60",
              )}
            >
              <table className="w-full min-w-5xl text-[13px]">
                <thead>
                  <tr className="border-b border-border text-left text-xs font-bold text-foreground [&>th]:py-3">
                    <th className="pr-3">Account</th>
                    <th className="w-[16%] pr-3">Customer</th>
                    <th className="pr-3 text-right">Term</th>
                    <th className="pr-3 text-right">Principal</th>
                    <th className="pr-3 text-right">Rate</th>
                    <th className="pr-3 text-right">Total due</th>
                    <th className="pr-3 text-right">Repaid</th>
                    <th className="w-[12%] pr-3 text-right">Remaining</th>
                    {filters.view === "collateral" && (
                      <th className="pr-3 text-right">Collateral held</th>
                    )}
                    <th className="pr-3">Due</th>
                    <th className="pr-3">Status</th>
                    <th className="pl-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <LoanRow
                      key={row.id}
                      row={row}
                      showCollateral={filters.view === "collateral"}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <ListingFooter
            page={page}
            pageSize={PAGE_SIZE}
            total={total}
            hrefFor={(p) => hrefFor(filters, p)}
          />
        </section>
      </div>

      {/* The application drawer renders here, over the book. */}
      <Outlet />
    </RailFrame>
  );
}

/* ------------------------------------------------------------------ totals --- */

/**
 * The book in money, as the four KPI cards the other ledgers open with. The
 * figures cover the search and the dates across every page, not the rows on
 * screen, and only loans that were disbursed — a pending application has lent
 * nothing yet.
 */
function TotalsBand({ totals }: { totals: LoanTotals }) {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
      <Stat
        label="Total loaned"
        value={formatPesewas(totals.disbursed)}
        tone="neutral"
      />
      <Stat
        label="Amount paid"
        value={formatPesewas(totals.repaid)}
        tone="in"
      />
      <Stat
        label="Outstanding"
        value={formatPesewas(totals.outstanding)}
        tone="revenue"
      />
      <Stat
        label="In arrears"
        value={formatPesewas(totals.arrears)}
        tone="danger"
      />
      {/* The customers' cash the branch holds as security — owed back to them
          once their loans are repaid, less what went to the loans. */}
      <Stat
        label="Collateral held"
        value={formatPesewas(totals.collateralHeld ?? 0)}
        tone="neutral"
      />
    </div>
  );
}

/** The dashboard's KPI tile, as the sales and ledger pages draw it. */
function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "in" | "danger" | "revenue" | "neutral";
}) {
  return (
    <div className="relative rounded-2xl bg-card p-4">
      {/* Keyed so a change of filter re-enters the number instead of snapping. */}
      <p
        key={value}
        className={cn(
          "tabular animate-in fade-in slide-in-from-bottom-1 text-lg font-bold tracking-tight duration-300 motion-reduce:animate-none",
          tone === "in" && "text-cash-in",
          tone === "danger" && "text-danger",
          tone === "revenue" && "text-revenue-foreground",
          tone === "neutral" && "text-foreground",
        )}
      >
        {value}
      </p>
      <p className="mt-1 text-xs font-medium">{label}</p>
    </div>
  );
}

/* ----------------------------------------------------------------------- rows --- */

function LoanRow({ row, showCollateral }: { row: Row; showCollateral: boolean }) {
  // Carried into the repayment drawer so it closes onto the same filters.
  const { search } = useLocation();
  const office = isOffice(useCurrentUser());
  // The collateral goes back only once the loan is repaid.
  const payable = row.status === "repaid" && row.collateralHeld > 0;

  // Approving posts to the loan's own page action. The fetcher is keyed so the
  // page can announce the answer: an approved row leaves the Pending view and
  // unmounts before it could say anything itself.
  const approval = useFetcher<ApprovalResult>({ key: APPROVAL_FETCHER });
  const busy = approval.state !== "idle";
  const [confirming, setConfirming] = useState(false);

  // Deleting posts to the loan's own page action, which reverses the money and
  // redirects back here on success; only a failure returns to this fetcher.
  const trash = useFetcher<{ ok?: boolean; message?: string }>();
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [trashReason, setTrashReason] = useState("");
  useEffect(() => {
    if (trash.state === "idle" && trash.data && !trash.data.ok) {
      toast.error(trash.data.message ?? "Could not delete the loan.");
    }
  }, [trash.state, trash.data]);

  return (
    <tr className="border-b border-border/60 last:border-0">
      {/* Links to the loan once it is past the queue, like "View loan" does. */}
      <td className="tabular py-3 pr-3 whitespace-nowrap">
        {row.accountNumber && !row.pending ? (
          <Link
            to={`/loans/${row.id}`}
            className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {row.accountNumber}
          </Link>
        ) : (
          <span className="text-muted-foreground">{row.accountNumber ?? "—"}</span>
        )}
      </td>

      <td className="py-3 pr-3">
        <Link
          to={`/customers/${row.customerId}`}
          className="block truncate font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none"
        >
          {row.customerName}
        </Link>
      </td>

      <td className="tabular py-3 pr-3 text-right whitespace-nowrap">
        {row.durationMonths} mo
      </td>

      <td className="tabular py-3 pr-3 text-right whitespace-nowrap">
        {formatPesewas(row.principal)}
      </td>

      {/* The rate is the one figure on a loan that moves. When it has climbed
          the ladder it says so here rather than only on the detail page —
          otherwise a row shows an interest figure nobody can reconcile. */}
      <td className="py-3 pr-3 text-right whitespace-nowrap">
        <span
          className={cn(
            "tabular inline-flex items-center gap-1",
            row.escalated && "font-semibold text-warning",
          )}
          title={
            row.escalated
              ? row.frozen
                ? "Escalated to the top of the ladder — the rate can rise no further."
                : "The rate has escalated since approval."
              : undefined
          }
        >
          {row.escalated && <TrendingUpIcon className="size-3.5" />}
          {row.ratePercent}%
        </span>
        {/* Nothing rises on its own any more: the office raises it. */}
        {row.rateDue !== null && (
          <span
            className="ml-1.5 rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-semibold text-warning"
            title={`Past the months ${row.ratePercent}% covers. Raise it from the loan page.`}
          >
            {row.rateDue}% due
          </span>
        )}
      </td>

      <td className="tabular py-3 pr-3 text-right whitespace-nowrap">
        {formatPesewas(row.totalDue)}
      </td>

      <td className="tabular py-3 pr-3 text-right whitespace-nowrap text-muted-foreground">
        {formatPesewas(row.totalRepaid)}
      </td>

      <td className="py-3 pr-3 text-right whitespace-nowrap">
        <span className="tabular font-semibold">
          {formatPesewas(row.remaining)}
        </span>
      </td>

      {/* Once the loan is repaid the collateral is the customer's to collect:
          the office pays it out from here, without opening the loan. */}
      {showCollateral && (
        <td className="tabular py-3 pr-3 text-right whitespace-nowrap">
          {formatPesewas(row.collateralHeld)}
          {office && payable && (
            <Button asChild size="sm" variant="outline" className="ml-2">
              <Link to={`/loans/${row.id}/collateral/return`} prefetch="intent">
                <HandCoinsIcon />
                Pay out
              </Link>
            </Button>
          )}
        </td>
      )}

      {/* No due date until approval builds the schedule — an em dash, not a
          blank, so the column reads as empty rather than broken. */}
      <td
        className={cn(
          "tabular py-3 pr-3 whitespace-nowrap",
          row.overdue !== null && row.status !== "repaid"
            ? "text-danger"
            : "text-muted-foreground",
        )}
      >
        {row.due ? formatAccraDate(`${row.due}T12:00:00Z`) : "—"}
      </td>

      <td className="py-3 pr-3 whitespace-nowrap">
        <span
          className={cn(
            "rounded-full px-2.5 py-1 text-[11px] font-medium",
            PILL[row.status],
          )}
          title={LOAN_STATUS_BLURBS[row.status]}
        >
          {LOAN_STATUS_LABELS[row.status]}
        </span>
      </td>

      {/* Every row carries the same menu, closed loans included. The state
          decides which items are usable, not whether the trigger exists — an
          actions column that is blank on some rows reads as broken. */}
      <td className="py-3 pl-3 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`Actions for ${row.customerName}’s loan`}
            className="inline-flex size-6 items-center justify-center rounded-full border border-border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <EllipsisIcon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {row.pending ? (
              // Approving is the office's; the counter sees it greyed.
              <DropdownMenuItem disabled={!office || busy} onSelect={() => setConfirming(true)}>
                <CheckIcon />
                Approve
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem asChild>
                <Link to={`/loans/${row.id}`}>
                  <EyeIcon />
                  View loan
                </Link>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem asChild disabled={!row.open}>
              <Link
                to={`/loans/repay/${row.id}${search}`}
                prefetch="intent"
                preventScrollReset
              >
                <BanknoteArrowDownIcon />
                Record repayment
              </Link>
            </DropdownMenuItem>
            {/* The collateral held on the loan, put toward it. The office's, and
                only while the loan is open and some collateral is still held —
                greyed otherwise, so it is always there to be found. */}
            <DropdownMenuItem
              asChild
              disabled={!office || !row.open || row.collateralHeld <= 0}
            >
              <Link to={`/loans/${row.id}/repay/collateral`} prefetch="intent">
                <ShieldIcon />
                Repay from collateral
              </Link>
            </DropdownMenuItem>
            {/* What is left of the collateral, paid out to the customer. The
                office's, and only once the loan is repaid — greyed otherwise. */}
            <DropdownMenuItem asChild disabled={!office || !payable}>
              <Link to={`/loans/${row.id}/collateral/return`} prefetch="intent">
                <HandCoinsIcon />
                Pay out collateral
              </Link>
            </DropdownMenuItem>
            {/* Changing a loan's terms is the office's. Nothing about a rejected
                application can change. */}
            <DropdownMenuItem asChild disabled={!office || row.status === "rejected"}>
              <Link to={`/loans/edit/${row.id}${search}`} prefetch="intent" preventScrollReset>
                <PencilIcon />
                Edit loan
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to={`/customers/${row.customerId}`}>
                <UserIcon />
                Customer
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* Deleting a loan is the office's, whatever state it is in — the
                counter sees it greyed. */}
            <DropdownMenuItem
              disabled={!office}
              variant="destructive"
              onSelect={(event) => {
                event.preventDefault();
                setConfirmTrash(true);
              }}
            >
              <Trash2Icon />
              Delete loan
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <AlertDialog open={confirmTrash} onOpenChange={setConfirmTrash}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {row.disbursed
                  ? `Delete ${row.customerName}’s loan and reverse its money?`
                  : `Move ${row.customerName}’s application to the trash?`}
              </AlertDialogTitle>
              {!row.disbursed && (
                <AlertDialogDescription>It can be restored from Trash.</AlertDialogDescription>
              )}
            </AlertDialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor={`trash-reason-${row.id}`} className="text-sm font-medium">
                Reason <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Textarea
                id={`trash-reason-${row.id}`}
                value={trashReason}
                onChange={(event) => setTrashReason(event.target.value)}
                rows={2}
                placeholder="Duplicate application."
              />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() =>
                  trash.submit(
                    { intent: "trash", reason: trashReason },
                    { method: "post", action: `/loans/${row.id}` },
                  )
                }
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {row.disbursed ? "Delete loan" : "Move to trash"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Approve {row.customerName}’s loan?</AlertDialogTitle>
              <AlertDialogDescription>
                {formatPesewas(row.principal)} over {row.durationMonths} months. The rate locks,
                the repayment schedule is set and the customer gets an SMS. This cannot be
                undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() =>
                  approval.submit(
                    { intent: "approve" },
                    { method: "post", action: `/loans/${row.id}` },
                  )
                }
              >
                Approve
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </td>
    </tr>
  );
}

function LoansEmpty({
  filters,
  narrowed,
}: {
  filters: Filters;
  narrowed: boolean;
}) {
  return (
    <Empty className="py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <LandmarkIcon className="size-6" />
        </EmptyMedia>
        <EmptyTitle>
          {narrowed
            ? "No matches"
            : filters.status === "all"
              ? "No loans yet"
              : filters.status === "pending"
                ? "Nothing waiting on a decision"
                : `Nothing ${filters.status}`}
        </EmptyTitle>
        <EmptyDescription>
          {filters.search
            ? `Nothing matched “${filters.search}”. Search by customer name or phone.`
            : narrowed
              ? "No loan matches those filters."
              : "Record an application and it will queue here for a decision."}
        </EmptyDescription>
      </EmptyHeader>
      {narrowed ? (
        <Button asChild variant="outline" size="sm">
          <Link to={hrefFor({ ...filters, search: "", from: "", to: "", view: "" })}>
            Clear filters
          </Link>
        </Button>
      ) : filters.status === "all" ? (
        <Button asChild size="sm">
          <Link to="/loans/new">
            <PlusIcon />
            New application
          </Link>
        </Button>
      ) : null}
    </Empty>
  );
}
