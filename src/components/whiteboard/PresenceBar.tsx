import { Crown } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BoardUser, PresenceUser } from "@/lib/whiteboard/types";

interface PresenceBarProps {
  me: BoardUser;
  presences: PresenceUser[];
}

export default function PresenceBar({ me, presences }: PresenceBarProps) {
  const shown = presences.slice(0, 5);
  const extra = presences.length - shown.length;

  return (
    <div className="flex items-center" aria-label={`${presences.length + 1} people on this board`}>
      <div className="flex -space-x-2">
        <Tooltip>
          <TooltipTrigger
            render={
              <div className="relative">
                <Avatar className="size-8 border-2 ring-2 ring-background" style={{ borderColor: me.color }}>
                  <AvatarImage src={me.imageUrl} alt={me.name} />
                  <AvatarFallback className="text-[10px] font-bold">
                    {me.name.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <span className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full border-2 border-background bg-emerald-500" />
              </div>
            }
          />
          <TooltipContent>{me.name} (you){me.role === "teacher" ? " · Teacher" : ""}</TooltipContent>
        </Tooltip>
        {shown.map((p) => (
          <Tooltip key={p.userId}>
            <TooltipTrigger
              render={
                <div className="relative">
                  <Avatar className="size-8 border-2 ring-2 ring-background" style={{ borderColor: p.color }}>
                    <AvatarImage src={p.imageUrl} alt={p.name} />
                    <AvatarFallback className="text-[10px] font-bold">
                      {p.name.slice(0, 2).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  {p.role === "teacher" && (
                    <span className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full bg-amber-400 text-amber-950 shadow-sm">
                      <Crown size={9} strokeWidth={2.5} />
                    </span>
                  )}
                </div>
              }
            />
            <TooltipContent>
              {p.name}
              {p.role === "teacher" ? " · Teacher" : ""} · {p.tool}
            </TooltipContent>
          </Tooltip>
        ))}
        {extra > 0 && (
          <div className="flex size-8 items-center justify-center rounded-full border-2 border-background bg-muted text-[10px] font-bold text-muted-foreground ring-2 ring-background">
            +{extra}
          </div>
        )}
      </div>
      <span className="ml-2.5 hidden items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-600 sm:flex dark:text-emerald-400">
        <span className="relative flex size-1.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60" />
          <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
        </span>
        {presences.length + 1} live
      </span>
    </div>
  );
}