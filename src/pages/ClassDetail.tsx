import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { PostPayload } from "../../convex/stream";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Activity, FileText, ListChecks, Megaphone, Plus, Presentation, Settings, Users, Vote,
} from "lucide-react";
import { TeacherAnalytics } from "@/components/classes/TeacherAnalytics";
import { StudentProgress } from "@/components/classes/StudentProgress";
import { ClassBoards } from "@/components/classes/ClassBoards";
import { ClassStream } from "@/components/classes/ClassStream";
import { CreatePostDialog } from "@/components/classes/CreatePostDialog";
import { CreatePollDialog } from "@/components/classes/CreatePollDialog";
import { StreamSettingsDialog } from "@/components/classes/StreamSettingsDialog";

export default function ClassDetail() {
  const { classId } = useParams<{ classId: Id<"classes"> }>();
  const navigate = useNavigate();

  const [composer, setComposer] = useState<{
    open: boolean;
    editPost: PostPayload | null;
  }>({ open: false, editPost: null });
  const [pollOpen, setPollOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const data = useQuery(api.classes.getClassDetails, {
    classId: classId as Id<"classes">,
  });

  if (data === undefined) {
    return (
      <div className="container mx-auto py-8 max-w-7xl px-4 md:px-6">
        <Skeleton className="h-12 w-1/3 mb-4" />
        <Skeleton className="h-6 w-1/4 mb-8" />
        <Skeleton className="h-[400px] w-full" />
      </div>
    );
  }

  const { name, description, role, roster } = data;
  const isTeacher = role === "teacher";
  const studentsCanPost = data.studentsCanPost ?? false;
  const studentsCanComment = data.studentsCanComment ?? true;

  return (
    <div className="container mx-auto py-4 sm:py-6 max-w-7xl px-4 md:px-6">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="truncate text-2xl font-bold tracking-tight sm:text-3xl">{name}</h1>
            <Badge className="shrink-0" variant={isTeacher ? "default" : "secondary"}>
              {isTeacher ? "Teacher" : "Student"}
            </Badge>
          </div>
          {description && (
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground sm:text-base">{description}</p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {isTeacher ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size="sm" className="gap-1.5">
                    <Plus size={15} /> Create
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  onClick={() => setComposer({ open: true, editPost: null })}
                >
                  <FileText size={14} /> Post
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setPollOpen(true)}>
                  <Vote size={14} /> Poll
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => navigate(`/generate?classId=${classId}`)}
                >
                  <ListChecks size={14} /> Class quiz
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            studentsCanPost && (
              <Button
                size="sm"
                className="gap-1.5"
                onClick={() => setComposer({ open: true, editPost: null })}
              >
                <Plus size={15} /> Post
              </Button>
            )
          )}
          {isTeacher && (
            <Button
              size="sm"
              variant="ghost"
              className="gap-1.5"
              aria-label="Class settings"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings size={15} />
              <span className="hidden sm:inline">Settings</span>
            </Button>
          )}
        </div>
      </div>

      <Tabs defaultValue="stream" className="w-full">
        <TabsList className="no-scrollbar mb-3 sm:mb-4 h-auto min-h-12 w-full sm:w-fit bg-muted/30 p-1 flex-nowrap justify-start overflow-x-auto group-data-horizontal/tabs:h-auto">
          <TabsTrigger value="stream" className="flex-1 flex-col gap-1 px-1 py-2 text-[11px] sm:flex-none sm:flex-row sm:gap-2 sm:px-6 sm:text-base">
            <Megaphone size={18} />
            Stream
          </TabsTrigger>
          <TabsTrigger value="boards" className="flex-1 flex-col gap-1 px-1 py-2 text-[11px] sm:flex-none sm:flex-row sm:gap-2 sm:px-6 sm:text-base">
            <Presentation size={18} />
            <span className="sm:hidden">Boards</span>
            <span className="hidden sm:inline">Whiteboards</span>
          </TabsTrigger>
          <TabsTrigger value="members" className="flex-1 flex-col gap-1 px-1 py-2 text-[11px] sm:flex-none sm:flex-row sm:gap-2 sm:px-6 sm:text-base">
            <Users size={18} />
            Members
          </TabsTrigger>
          <TabsTrigger value="analytics" className="flex-1 flex-col gap-1 px-1 py-2 text-[11px] sm:flex-none sm:flex-row sm:gap-2 sm:px-6 sm:text-base">
            <Activity size={18} />
            <span className="sm:hidden">{isTeacher ? "Analytics" : "Progress"}</span>
            <span className="hidden sm:inline">{isTeacher ? "Class Analytics" : "My Progress"}</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="stream">
          <ClassStream
            classId={classId as Id<"classes">}
            isTeacher={isTeacher}
            studentsCanComment={studentsCanComment}
            onEditPost={(post) => setComposer({ open: true, editPost: post })}
          />
        </TabsContent>

        <TabsContent value="boards">
          <ClassBoards classId={classId as Id<"classes">} isTeacher={isTeacher} />
        </TabsContent>

        <TabsContent value="members">
          <Card>
            <CardHeader>
              <CardTitle>Class Members</CardTitle>
              <CardDescription>{roster.length} members total</CardDescription>
            </CardHeader>
            <CardContent className="p-0 sm:p-6">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="min-w-[200px]">User</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead className="hidden sm:table-cell">Joined</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {/* Sort: Teachers first, then alphabetical by name */}
                    {[...roster].filter((m): m is NonNullable<typeof m> => !!m).sort((a, b) => {
                      if (a.role !== b.role) return a.role === "teacher" ? -1 : 1;
                      return a.name.localeCompare(b.name);
                    }).map((member) => (
                      <TableRow key={member._id}>
                        <TableCell className="flex items-center gap-3 py-4">
                          <Avatar className="h-8 w-8 shrink-0">
                            <AvatarImage src={member.imageUrl} alt={member.name} />
                            <AvatarFallback>{member.name.substring(0, 2).toUpperCase()}</AvatarFallback>
                          </Avatar>
                          <div className="flex flex-col min-w-0">
                            <span className="font-medium truncate">{member.name}</span>
                            <span className="text-xs text-muted-foreground truncate">{member.email}</span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant={member.role === "teacher" ? "default" : "secondary"}>
                            {member.role === "teacher" ? "Teacher" : "Student"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm hidden sm:table-cell">
                          {new Date(member.joinedAt).toLocaleDateString()}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="analytics">
          {isTeacher ? (
            <TeacherAnalytics classId={classId as Id<"classes">} />
          ) : (
            <StudentProgress classId={classId as Id<"classes">} />
          )}
        </TabsContent>
      </Tabs>

      <CreatePostDialog
        classId={classId as Id<"classes">}
        open={composer.open}
        onOpenChange={(open) => setComposer({ open, editPost: open ? composer.editPost : null })}
        isTeacher={isTeacher}
        editPost={composer.editPost}
      />
      <CreatePollDialog
        classId={classId as Id<"classes">}
        open={pollOpen}
        onOpenChange={setPollOpen}
      />
      <StreamSettingsDialog
        classId={classId as Id<"classes">}
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        studentsCanPost={studentsCanPost}
        studentsCanComment={studentsCanComment}
        inviteCode={data.inviteCode}
      />
    </div>
  );
}
