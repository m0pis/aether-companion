import JSZip from 'jszip';
import type { CatalogModel, StoredModel } from '../types';

const DB_NAME = 'aether_models_db';
const DB_VERSION = 1;
const STORE = 'models';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listStoredModels(): Promise<Omit<StoredModel, 'blob'>[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => {
      const rows = (req.result as StoredModel[]).map(({ blob: _blob, ...meta }) => meta);
      rows.sort((a, b) => b.addedAt - a.addedAt);
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getStoredModel(id: string): Promise<StoredModel | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve((req.result as StoredModel) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function saveStoredModel(model: StoredModel): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(model);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteStoredModel(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Inspects an uploaded file (or .zip archive) so that Sketchfab .zip containing .vrm/.glb
 * is automatically unpacked and imported as 3D instead of failing as Spine 2D.
 */
export async function prepareImportedModel(file: File): Promise<{ name: string; type: 'vrm' | 'spine'; blob: Blob }> {
  const lower = file.name.toLowerCase();
  const baseName = file.name.replace(/\.(vrm|glb|gltf|zip)$/i, '');

  if (lower.endsWith('.zip')) {
    try {
      const zip = await JSZip.loadAsync(file);
      const entries = Object.values(zip.files).filter((f) => !f.dir);
      const hasSpineAtlas = entries.some((f) => /\.atlas(\.txt)?$/i.test(f.name));
      const vrmOrGlb = entries.find((f) => /\.(vrm|glb)$/i.test(f.name));

      if (!hasSpineAtlas && vrmOrGlb) {
        const extractedBlob = await vrmOrGlb.async('blob');
        const extractedName =
          vrmOrGlb.name.split('/').pop()?.replace(/\.(vrm|glb)$/i, '') || baseName;
        return { name: extractedName, type: 'vrm', blob: extractedBlob };
      }
    } catch {
      // fall through as spine zip
    }
    return { name: baseName, type: 'spine', blob: file };
  }

  return { name: baseName, type: 'vrm', blob: file };
}

export async function fetchCatalog(url: string): Promise<CatalogModel[]> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (Array.isArray(data)) return data as CatalogModel[];
  if (Array.isArray(data.models)) return data.models as CatalogModel[];
  return [];
}

export async function downloadModelToDb(
  url: string,
  name: string,
  type: 'vrm' | 'spine',
  onProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<StoredModel> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Ошибка загрузки (HTTP ${res.status})`);

  const total = Number(res.headers.get('content-length') || '0');
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        onProgress?.(loaded, total);
      }
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer());
    chunks.push(buf);
    loaded = buf.byteLength;
    onProgress?.(loaded, total);
  }

  const blob = new Blob(chunks as unknown as BlobPart[]);
  const id = `model_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const record: StoredModel = {
    id,
    name: name.trim() || url.split('/').pop()?.split('?')[0] || 'Avatar',
    type,
    size: blob.size,
    addedAt: Date.now(),
    blob,
  };
  await saveStoredModel(record);
  return record;
}
