/** What the host and the thread of a program say to each other. All of it is text. */

export interface WorkerInput {
  code: string;
  typescript: boolean;
  prelude: string;
  /** JSON */
  given: string;
  /** Epoch ms */
  deadline: number;
}

export type FromWorker =
  | { type: 'call'; id: number; name: string; args: string }
  | { type: 'log'; line: string }
  | { type: 'done'; value: string | undefined }
  | { type: 'failed'; name?: string; message: string; line?: number };

/** The answer to a call (JSON, or the message of what went wrong), or that the run is over. */
export type ToWorker = { id: number; failed: boolean; text: string } | 'end';
