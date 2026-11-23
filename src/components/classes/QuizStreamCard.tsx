import { Link } from "react-router-dom";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { BarChart, Edit, Play, Trash } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { QuizPayload } from "../../../convex/stream";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { timeAgo } from "@/lib/time";

interface QuizStreamCardProps {
  quiz: QuizPayload;
  isTeacher: boolean;
}

export function QuizStreamCard({ quiz, isTeacher }: QuizStreamCardProps) {
  const deleteQuiz = useMutation(api.quiz.deleteQuiz);

  return (
    <Card className="gap-0 p-4 sm:p-5">
      <CardHeader className="p-0">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                Quiz
              </Badge>
              <span className="text-xs text-muted-foreground">
                by {quiz.authorName} · {timeAgo(quiz.createdAt)}
              </span>
            </div>
            <h3 className="mt-1.5 break-words text-base font-semibold tracking-tight">
              {quiz.title}
            </h3>
            {quiz.description && (
              <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
                {quiz.description}
              </p>
            )}
          </div>

          {isTeacher ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                render={
                  <Link to={`/my-quizzes/${quiz._id}/scores`}>
                    <BarChart size={14} /> Analytics
                  </Link>
                }
              />
              <Button
                size="sm"
                className="h-8 text-xs"
                render={
                  <Link to={`/my-quizzes/${quiz._id}/edit`}>
                    <Edit size={14} /> Edit
                  </Link>
                }
              />
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 p-0 text-destructive hover:bg-destructive/10"
                aria-label="Delete quiz"
                onClick={() => {
                  if (window.confirm("Permanently delete this quiz?")) {
                    deleteQuiz({ quizId: quiz._id }).then(() =>
                      toast.success("Quiz deleted.")
                    );
                  }
                }}
              >
                <Trash size={14} />
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              className="h-8 shrink-0"
              onClick={() => window.open(`/quiz/${quiz.accessCode}`, "_blank")}
            >
              <Play size={15} /> Take Quiz
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-0">
        <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {quiz.timeLimitSeconds !== undefined && (
            <span>Time: {Math.round(quiz.timeLimitSeconds / 60)} mins</span>
          )}
          <span>
            Attempts:{" "}
            {quiz.allowUnlimitedAttempts
              ? "Unlimited"
              : `${quiz.maxAttempts ?? 1} Remaining`}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
