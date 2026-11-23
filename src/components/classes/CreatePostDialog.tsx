import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { Loader2, X } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { PostPayload } from "../../../convex/stream";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const MAX_ATTACHMENTS = 5;
const MAX_BYTES = 25 * 1024 * 1024;

interface Attachment {
  storageId: Id<"_storage">;
  name: string;
  contentType: string;
  size: number;
}

interface CreatePostDialogProps {
  classId: Id<"classes">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isTeacher: boolean;
  /** When set, the dialog edits this post instead of creating one. */
  editPost?: PostPayload | null;
}

export function CreatePostDialog({
  classId,
  open,
  onOpenChange,
  isTeacher,
  editPost,
}: CreatePostDialogProps) {
  const generateUploadUrl = useMutation(api.files.generateUploadUrl);
  const createPost = useMutation(api.posts.createPost);
  const updatePost = useMutation(api.posts.updatePost);

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [isPinned, setIsPinned] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Reset fields whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    setTitle(editPost?.title ?? "");
    setBody(editPost?.body ?? "");
    setIsPinned(editPost?.isPinned ?? false);
    setAttachments(editPost?.attachments ?? []);
  }, [open, editPost]);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (files.length + attachments.length > MAX_ATTACHMENTS) {
      toast.error(`Maximum ${MAX_ATTACHMENTS} attachments per post`);
      return;
    }
    setUploading(true);
    try {
      const uploaded: Attachment[] = [];
      for (const file of Array.from(files)) {
        if (file.size > MAX_BYTES) {
          throw new Error(`${file.name} is larger than 25 MB`);
        }
        const uploadUrl = await generateUploadUrl();
        const res = await fetch(uploadUrl, {
          method: "POST",
          headers: { "Content-Type": file.type },
          body: file,
        });
        if (!res.ok) throw new Error(`Upload failed for ${file.name}`);
        const { storageId } = (await res.json()) as { storageId: string };
        uploaded.push({
          storageId: storageId as Id<"_storage">,
          name: file.name,
          contentType: file.type || "application/octet-stream",
          size: file.size,
        });
      }
      setAttachments((prev) => [...prev, ...uploaded]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const canSubmit =
    !uploading &&
    !saving &&
    (title.trim().length > 0 ||
      body.trim().length > 0 ||
      attachments.length > 0);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    try {
      const fields = {
        title: title.trim(),
        body: body.trim(),
        attachments,
        ...(isTeacher ? { isPinned } : {}),
      };
      if (editPost) {
        await updatePost({ postId: editPost._id, ...fields });
        toast.success("Post updated");
      } else {
        await createPost({ classId, ...fields });
        toast.success("Posted to the class stream");
      }
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save post");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editPost ? "Edit post" : "New announcement"}</DialogTitle>
          <DialogDescription>
            {editPost
              ? "Update what the class sees in the stream."
              : "Share an update, instructions, or learning material with your class."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="post-title">Title (optional)</Label>
            <Input
              id="post-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Midterm moved to Thursday"
              maxLength={200}
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="post-body">Message</Label>
            <Textarea
              id="post-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write something for the class…"
              maxLength={5000}
              className="min-h-28 max-h-[45vh]"
              autoFocus
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="post-files">
              Attachments {uploading && "(uploading…)"}
            </Label>
            <Input
              id="post-files"
              type="file"
              multiple
              disabled={uploading || attachments.length >= MAX_ATTACHMENTS}
              onChange={(e) => {
                handleFiles(e.target.files);
                e.target.value = "";
              }}
            />
            {attachments.length > 0 && (
              <ul className="flex flex-col gap-1.5">
                {attachments.map((a) => (
                  <li
                    key={a.storageId}
                    className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-sm"
                  >
                    <span className="truncate font-medium">{a.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {Math.max(1, Math.round(a.size / 1024))} KB
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="ml-auto shrink-0"
                      aria-label={`Remove ${a.name}`}
                      onClick={() =>
                        setAttachments((prev) =>
                          prev.filter((x) => x.storageId !== a.storageId)
                        )
                      }
                    >
                      <X />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {isTeacher && (
            <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2.5">
              <span className="text-sm">
                <span className="font-medium">Pin to top</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  Keep this post above the rest of the stream
                </span>
              </span>
              <Switch checked={isPinned} onCheckedChange={setIsPinned} />
            </label>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {saving ? (
              <Loader2 className="animate-spin" />
            ) : editPost ? (
              "Save changes"
            ) : (
              "Post"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
