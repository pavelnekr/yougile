function openDrafts(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("portal-letter-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("attachments");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readAttachmentDraft(key: string): Promise<File[]> {
  const db = await openDrafts();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("attachments", "readonly");
      const request = transaction.objectStore("attachments").get(key);
      request.onsuccess = () => resolve(request.result ?? []);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

async function updateAttachmentDrafts(update: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openDrafts();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("attachments", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      update(transaction.objectStore("attachments"));
    });
  } finally {
    db.close();
  }
}

export function writeAttachmentDraft(key: string, files: File[]) {
  return updateAttachmentDrafts((store) => {
    if (files.length) store.put(files, key);
    else store.delete(key);
  });
}

export function clearAttachmentDrafts(keys: string[]) {
  return updateAttachmentDrafts((store) => keys.forEach((key) => store.delete(key)));
}
