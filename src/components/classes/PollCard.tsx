import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import {
  BarChart3, Check, Clock, Lock, LockOpen, MoreHorizontal, Trash2, Vote,
} from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { PollPayload } from "../../../convex/stream";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDateTime, timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

interface PollCardProps {
  poll: PollPayload;
  isTeacher: boolean;
}

export function PollCard({ poll, isTeacher }: PollCardProps) {
  const vote = useMutation(api.polls.vote);
  const setPollOpen = useMutation(api.polls.setPollOpen);
  const deletePoll = useMutation(api.polls.deletePoll);

  const [multiSelection, setMultiSelection] = useState<string[]>([]);
  // Reset the multi-select draft whenever the server-side vote changes.
  // Comparing signatures during render (instead of a setState effect)
  // avoids cascading renders and keeps the draft stable while other
  // polls in the stream update.
  const [voteSignature, setVoteSignature] = useState("");
  const signature = [...(poll.myVote ?? [])].sort().join("|");
  if (voteSignature !== signature) {
    setVoteSignature(signature);
    setMultiSelection(poll.myVote ?? []);
  }

  const canVote = !poll.isClosed;
  const myVote = poll.myVote ?? [];
  const total = poll.totalVotes ?? 0;

  const handleSingleVote = (optionId: string) => {
    const next = myVote.includes(optionId) ? [] : [optionId];
    vote({ pollId: poll._id, optionIds: next }).catch((err) =>
      toast.error(err instanceof Error ? err.message : "Could not vote")
    );
  };

  const toggleMulti = (optionId: string) => {
    setMultiSelection((prev) =>
      prev.includes(optionId)
        ? prev.filter((x) => x !== optionId)
        : [...prev, optionId]
    );
  };

  const submitMulti = () => {
    vote({ pollId: poll._id, optionIds: multiSelection }).catch((err) =>
      toast.error(err instanceof Error ? err.message : "Could not vote")
    );
  };

  const multiDirty =
    [...multiSelection].sort().join("|") !== [...myVote].sort().join("|");

  return (
    <Card className="gap-0 p-4 sm:p-5">
      {/* Header */}
      <div className="flex items-start gap-3">
        <Avatar className="h-9 w-9 shrink-0">
          <AvatarImage src={poll.authorImageUrl} alt={poll.authorName} />
          <AvatarFallback>{poll.authorName.substring(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="truncate text-sm font-semibold">{poll.authorName}</span>
              <Badge variant="secondary" className="gap-1 px-1.5 py-0 text-[10px]">
                <Vote size={10} /> Poll
              </Badge>
            </div>
            <span className="text-xs text-muted-foreground">{timeAgo(poll.createdAt)}</span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {poll.isClosed ? (
              <Badge variant="outline" className="gap-1 text-[10px]">
                <Lock size={10} /> Closed
              </Badge>
            ) : (
              <Badge className="gap-1 bg-emerald-600 text-[10px]">
                <LockOpen size={10} /> Open
              </Badge>
            )}
            {isTeacher && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="ghost" size="icon-xs" aria-label="Poll options" />}
                >
                  <MoreHorizontal size={15} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem
                    onClick={() =>
                      setPollOpen({ pollId: poll._id, isOpen: !poll.isOpen })
                        .then(() => toast.success(poll.isOpen ? "Poll closed" : "Poll reopened"))
                        .catch(() => toast.error("Could not update poll"))
                    }
                  >
                    {poll.isOpen ? <Lock size={14} /> : <LockOpen size={14} />}
                    {poll.isOpen ? "Close voting" : "Reopen voting"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() =>
                      deletePoll({ pollId: poll._id })
                        .then(() => toast.success("Poll deleted"))
                        .catch(() => toast.error("Could not delete poll"))
                    }
                  >
                    <Trash2 size={14} /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </div>

      {/* Question */}
      <p className="mt-3 break-words whitespace-pre-wrap text-[15px] font-medium leading-snug">
        {poll.question}
      </p>

      {/* Options */}
      <div className="mt-3 flex flex-col gap-2">
        {poll.options.map((option) => {
          const votes = option.votes ?? 0;
          const pct = total > 0 ? Math.round((votes / total) * 100) : 0;
          const selected = myVote.includes(option.id);
          const pending = multiSelection.includes(option.id);

          if (!poll.resultsVisible && canVote && !poll.allowMultiple) {
            // Vote-in-progress: tap an option to vote instantly.
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => handleSingleVote(option.id)}
                className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-background px-3 py-2.5 text-left text-sm font-medium transition-colors hover:border-primary/60 hover:bg-primary/5"
              >
                <span className="size-3.5 shrink-0 rounded-full border-2 border-muted-foreground/40" />
                {option.text}
              </button>
            );
          }

          if (!poll.resultsVisible && canVote && poll.allowMultiple) {
            // Multi-select before voting: checkboxes + submit.
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => toggleMulti(option.id)}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left text-sm font-medium transition-colors",
                  pending
                    ? "border-primary bg-primary/10"
                    : "border-border/70 bg-background hover:border-primary/60 hover:bg-primary/5"
                )}
              >
                <span
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded border-2",
                    pending
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/40"
                  )}
                >
                  {pending && <Check size={11} strokeWidth={3} />}
                </span>
                {option.text}
              </button>
            );
          }

          // Results view — counts revealed. Single-choice polls stay
          // tappable so voters can switch or remove their vote.
          const resultRow = (
            <>
              <div
                className="absolute inset-y-0 left-0 bg-primary/10"
                style={{ width: `${pct}%` }}
              />
              <div className="relative flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  {selected && (
                    <Check size={14} className="shrink-0 text-primary" strokeWidth={3} />
                  )}
                  <span className="truncate">{option.text}</span>
                </span>
                {poll.resultsVisible && (
                  <span className="shrink-0 text-xs font-semibold tabular-nums text-muted-foreground">
                    {votes} · {pct}%
                  </span>
                )}
              </div>
            </>
          );

          const rowClasses = cn(
            "relative overflow-hidden rounded-lg border px-3 py-2.5 text-left",
            selected ? "border-primary/60 bg-primary/5" : "border-border/70"
          );

          if (canVote && !poll.allowMultiple) {
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => handleSingleVote(option.id)}
                className={cn(rowClasses, "transition-colors hover:border-primary/60")}
              >
                {resultRow}
              </button>
            );
          }
          return (
            <div key={option.id} className={rowClasses}>
              {resultRow}
            </div>
          );
        })}

        {/* Hidden-results hints & multi-select submit */}
        {!poll.resultsVisible && !poll.isClosed && (
          <div className="mt-1 flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {poll.allowMultiple
                ? "Select options, then submit — results appear after you vote."
                : "Tap an option to vote — results appear after you vote."}
            </p>
            {poll.allowMultiple && (
              <Button size="sm" onClick={submitMulti} disabled={multiSelection.length === 0}>
                Vote
              </Button>
            )}
          </div>
        )}

        {/* Change vote (multiple choice, results visible, still open) */}
        {poll.resultsVisible && poll.allowMultiple && canVote && (
          <div className="mt-1 flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              Select different options to change your vote.
            </p>
            <Button
              size="sm"
              variant={multiDirty ? "default" : "outline"}
              onClick={submitMulti}
              disabled={!multiDirty}
            >
              Update vote
            </Button>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <BarChart3 size={12} />
          {poll.resultsVisible
            ? `${total} ${total === 1 ? "vote" : "votes"}`
            : "Results hidden until you vote"}
        </span>
        {poll.closesAt !== undefined && !poll.isClosed && (
          <span className="flex items-center gap-1">
            <Clock size={12} /> Closes {formatDateTime(poll.closesAt)}
          </span>
        )}
      </div>
    </Card>
  );
}
