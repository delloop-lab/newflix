export type BatchProgress = {
  processed: number;
  total: number;
  batchIndex: number;
  totalBatches: number;
  cancelled: boolean;
};

export type BatchRunOptions = {
  /** Maximum items processed per batch before yielding to the event loop. */
  batchSize: number;
  /** Maximum concurrent workers inside a single batch. */
  concurrency: number;
  /** Cooldown pause (ms) between batches so HTTP / TV / video streaming stays responsive. */
  pauseBetweenBatchesMs?: number;
  /** Optional cancellation check evaluated between items and batches. */
  shouldCancel?: () => boolean;
  /** Optional progress callback fired as items finish. */
  onProgress?: (progress: BatchProgress) => void;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Process a potentially large list (1,000+ NAS files) in small bounded batches with
 * capped concurrency and mandatory event-loop breathers between batches so the
 * server and UI never stall.
 */
export async function runInBatches<T>(
  items: T[],
  options: BatchRunOptions,
  worker: (item: T, index: number) => Promise<void>,
): Promise<BatchProgress> {
  const total = items.length;
  const batchSize = Math.max(1, Math.floor(options.batchSize || 25));
  const concurrency = Math.max(1, Math.min(batchSize, Math.floor(options.concurrency || 2)));
  const pauseMs = Math.max(0, Math.floor(options.pauseBetweenBatchesMs ?? 80));
  const totalBatches = total === 0 ? 0 : Math.ceil(total / batchSize);

  let processed = 0;
  let cancelled = false;

  for (let batchIndex = 0; batchIndex < totalBatches; batchIndex += 1) {
    if (options.shouldCancel?.()) {
      cancelled = true;
      break;
    }

    const start = batchIndex * batchSize;
    const end = Math.min(total, start + batchSize);
    let cursor = start;

    const runners = Array.from({ length: Math.min(concurrency, end - start) }, async () => {
      while (cursor < end) {
        if (options.shouldCancel?.()) {
          cancelled = true;
          return;
        }
        const currentIndex = cursor;
        cursor += 1;
        await worker(items[currentIndex], currentIndex);
        processed += 1;
        options.onProgress?.({
          processed,
          total,
          batchIndex: batchIndex + 1,
          totalBatches,
          cancelled,
        });
      }
    });

    await Promise.all(runners);

    if (options.shouldCancel?.()) {
      cancelled = true;
      break;
    }

    // Give Fastify HTTP requests, TV browsing, and media streams breathing room.
    await yieldEventLoop();
    if (pauseMs > 0 && batchIndex + 1 < totalBatches) {
      await sleep(pauseMs);
    }
  }

  const finalProgress: BatchProgress = {
    processed,
    total,
    batchIndex: Math.min(totalBatches, Math.ceil(processed / batchSize)),
    totalBatches,
    cancelled,
  };
  options.onProgress?.(finalProgress);
  return finalProgress;
}
