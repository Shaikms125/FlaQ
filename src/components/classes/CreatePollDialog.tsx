import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Loader2, Plus, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;

interface CreatePollDialogProps {
  classId: Id<"classes">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreatePollDialog({
  classId,
  open,
  onOpenChange,
}: CreatePollDialogProps) {
  const createPoll = useMutation(api.polls.createPoll);

  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [closesAt, setClosesAt] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuestion("");
    setOptions(["", ""]);
    setAllowMultiple(false);
    setClosesAt("");
  }, [open]);

  const setOption = (index: number, value: string) => {
    setOptions((prev) => prev.map((o, i) => (i === index ? value : o)));
  };

  const canSubmit =
    !saving &&
    question.trim().length > 0 &&
    options.filter((o) => o.trim().length > 0).length >= MIN_OPTIONS;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      await createPoll({
        classId,
        question: question.trim(),
        options: options.map((o) => o.trim()).filter(Boolean),
        allowMultiple,
        closesAt: closesAt ? new Date(closesAt).getTime() : undefined,
      });
      toast.success("Poll posted to the class stream");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create poll");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New class poll</DialogTitle>
          <DialogDescription>
            Ask the class anything — "When should the exam be?", "Which topic
            should we revise first?" — and students vote right in the stream.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="poll-question">Question</Label>
            <Input
              id="poll-question"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="e.g. When should we hold the exam?"
              maxLength={500}
              autoFocus
            />
          </div>

          <div className="grid gap-2">
            <Label>Options</Label>
            <div className="flex flex-col gap-2">
              {options.map((option, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    value={option}
                    onChange={(e) => setOption(i, e.target.value)}
                    placeholder={`Option ${i + 1}`}
                    maxLength={160}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && options.length < MAX_OPTIONS) {
                        e.preventDefault();
                        setOptions((prev) => [...prev, ""]);
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="shrink-0 text-muted-foreground"
                    disabled={options.length <= MIN_OPTIONS}
                    aria-label={`Remove option ${i + 1}`}
                    onClick={() =>
                      setOptions((prev) => prev.filter((_, x) => x !== i))
                    }
                  >
                    <X />
                  </Button>
                </div>
              ))}
            </div>
            {options.length < MAX_OPTIONS && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit gap-1.5"
                onClick={() => setOptions((prev) => [...prev, ""])}
              >
                <Plus /> Add option
              </Button>
            )}
          </div>

          <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2.5">
            <span className="text-sm">
              <span className="font-medium">Allow multiple answers</span>
              <span className="ml-2 text-xs text-muted-foreground">
                Students can select several options
              </span>
            </span>
            <Switch checked={allowMultiple} onCheckedChange={setAllowMultiple} />
          </label>

          <div className="grid gap-2">
            <Label htmlFor="poll-closes">
              Close voting at (optional)
            </Label>
            <Input
              id="poll-closes"
              type="datetime-local"
              value={closesAt}
              onChange={(e) => setClosesAt(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Leave empty to keep the poll open until you close it manually.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {saving ? <Loader2 className="animate-spin" /> : "Create poll"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
