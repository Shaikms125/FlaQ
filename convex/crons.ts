import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "sweep stale whiteboard presence",
  { seconds: 60 },
  internal.whiteboards.gcPresence,
  {}
);

export default crons;