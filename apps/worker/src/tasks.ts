import type { Task, TaskList } from "graphile-worker";

// The log line is a bare word on purpose: no job id, payload field, or any
// other identifier may ever appear in worker output.
export const heartbeat: Task = () => {
  console.log("heartbeat");
};

export const taskRegistry: TaskList = {
  heartbeat,
};
