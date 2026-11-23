import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Copy, Loader2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

interface StreamSettingsDialogProps {
  classId: Id<"classes">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  studentsCanPost: boolean;
  studentsCanComment: boolean;
  inviteCode: string;
}

export function StreamSettingsDialog({
  classId,
  open,
  onOpenChange,
  studentsCanPost,
  studentsCanComment,
  inviteCode,
}: StreamSettingsDialogProps) {
  const updateClassSettings = useMutation(api.classes.updateClassSettings);
  const [canPost, setCanPost] = useState(studentsCanPost);
  const [canComment, setCanComment] = useState(studentsCanComment);
  const [saving, setSaving] = useState(false);

  // Sync from props each time the dialog opens.
  useEffect(() => {
    if (open) {
      setCanPost(studentsCanPost);
      setCanComment(studentsCanComment);
    }
  }, [open, studentsCanPost, studentsCanComment]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateClassSettings({
        classId,
        studentsCanPost: canPost,
        studentsCanComment: canComment,
      });
      toast.success("Class settings saved");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Class settings</DialogTitle>
          <DialogDescription>
            Invite code and stream permissions for this class.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Class invite code
            </div>
            <div className="font-mono text-lg font-bold tracking-widest text-primary">
              {inviteCode}
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 gap-1.5"
            onClick={() => {
              navigator.clipboard.writeText(inviteCode);
              toast.success("Invite code copied to clipboard!");
            }}
          >
            <Copy size={14} /> Copy
          </Button>
        </div>

        <div className="flex flex-col gap-2">
          <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2.5">
            <span className="text-sm">
              <span className="font-medium">Students can post</span>
              <span className="ml-2 text-xs text-muted-foreground">
                Students can create their own posts
              </span>
            </span>
            <Switch checked={canPost} onCheckedChange={setCanPost} />
          </label>

          <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2.5">
            <span className="text-sm">
              <span className="font-medium">Students can comment</span>
              <span className="ml-2 text-xs text-muted-foreground">
                Students can reply to posts in the stream
              </span>
            </span>
            <Switch checked={canComment} onCheckedChange={setCanComment} />
          </label>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : "Save settings"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
