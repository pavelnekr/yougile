import { fromBufferPromise, type Entry } from "yauzl";

export class BlocksLogUploadError extends Error {
  constructor(message: string, readonly statusCode: 400 | 413, options?: ErrorOptions) {
    super(message, options);
  }
}

export async function readBlocksLogZip(buffer: Buffer, maxBytes: number): Promise<Buffer> {
  try {
    const zip = await fromBufferPromise(buffer, { autoClose: false });
    try {
      let csv: Entry | undefined;
      for await (const entry of zip.eachEntry()) {
        if (!entry.fileName.toLowerCase().endsWith(".csv")) continue;
        if (csv) throw new BlocksLogUploadError("В ZIP-архиве должен быть только один CSV-отчёт.", 400);
        csv = entry;
      }

      if (!csv) throw new BlocksLogUploadError("В ZIP-архиве не найден CSV-отчёт.", 400);
      const sizeError = "CSV-отчёт внутри ZIP-архива превышает допустимый размер.";
      if (csv.uncompressedSize > maxBytes) throw new BlocksLogUploadError(sizeError, 413);

      const stream = await zip.openReadStreamPromise(csv);
      const chunks: Buffer[] = [];
      let bytesRead = 0;
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        bytesRead += chunk.length;
        if (bytesRead > maxBytes) throw new BlocksLogUploadError(sizeError, 413);
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, bytesRead);
    } finally {
      zip.close();
    }
  } catch (error) {
    if (error instanceof BlocksLogUploadError) throw error;
    throw new BlocksLogUploadError("Не удалось прочитать ZIP-архив. Проверьте, что он открывается без пароля.", 400, { cause: error });
  }
}
