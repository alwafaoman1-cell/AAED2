// React Query owns identity, caching and deduplication. Serialize live reads,
// drop obsolete searches and prioritize visible lists over background counts.
// A cancelled request must not hold up navigation or satisfy a later refresh.
type Read = () => Promise<void>;
const foreground: Read[] = [];
const background: Read[] = [];
let running = false;

async function drain() {
  if (running) return;
  running = true;
  try {
    let next: Read | undefined;
    while ((next = foreground.shift() ?? background.shift())) await next();
  } finally {
    running = false;
  }
}

export function runVehicleCenterRead<T>(
  signal: AbortSignal, read: () => Promise<T>, priority: "list" | "count" = "list",
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const queue = priority === "list" ? foreground : background;
    let release: (() => void) | undefined;
    function cancel() {
      const index = queue.indexOf(task);
      if (index >= 0) queue.splice(index, 1);
      reject(new DOMException("Cancelled vehicle center read", "AbortError"));
      release?.();
    }
    function task() {
      return new Promise<void>((done) => {
        release = done;
        async function send() {
          try {
            resolve(await read());
          } catch (error) {
            reject(error);
          } finally {
            signal.removeEventListener("abort", cancel);
            done();
          }
        }
        void send();
      });
    }
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    queue.push(task);
    void drain();
  });
}
