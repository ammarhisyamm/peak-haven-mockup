import type { EditorDoc } from '../state/editor';
import type { FaceKey } from '../constants/presets';
import type { ViewSettings } from '../state/settings';
import type { LabelDesign } from './label/model';

/** The background a project was saved with. */
type StoredScene = Pick<ViewSettings, 'backdrop' | 'propMoves' | 'bgColor' | 'transparentBg'>;

/**
 * Saved projects in the browser's IndexedDB. Artwork is stored as Blobs (object URLs don't
 * survive a reload) and turned back into object URLs on load.
 */

export interface StoredProject {
  id: string;
  name: string;
  updatedAt: number;
  thumbnail: string;
  doc: Omit<EditorDoc, 'artwork'>;
  artwork: Partial<Record<FaceKey, Blob>>;
  /** Missing in projects saved before scenes were kept. */
  scene?: StoredScene;
  /** The design as it was uploaded (a PDF keeps its sharp shapes), for making the print file later. */
  printFile?: File;
}

/** A label design kept as a starting point for other products. */
export interface StoredLabel {
  id: string;
  name: string;
  updatedAt: number;
  thumbnail: string;
  design: LabelDesign;
}

const DB_NAME = 'peak-haven-mockups';
type Store = 'projects' | 'labels';
/** The design being worked on, kept in case the page closes. */
export const DRAFT_ID = 'draft';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of ['projects', 'labels'] satisfies Store[]) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(name: Store, mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(name, mode).objectStore(name));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function listProjects(): Promise<StoredProject[]> {
  const all = await run<StoredProject[]>('projects', 'readonly', (s) => s.getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveProject(project: StoredProject): Promise<IDBValidKey> {
  return run('projects', 'readwrite', (s) => s.put(project));
}

export function deleteProject(id: string): Promise<undefined> {
  return run('projects', 'readwrite', (s) => s.delete(id));
}

export async function listLabels(): Promise<StoredLabel[]> {
  const all = await run<StoredLabel[]>('labels', 'readonly', (s) => s.getAll());
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveLabel(label: StoredLabel): Promise<IDBValidKey> {
  return run('labels', 'readwrite', (s) => s.put(label));
}

export function deleteLabel(id: string): Promise<undefined> {
  return run('labels', 'readwrite', (s) => s.delete(id));
}

/** Snapshots the editor document, fetching each artwork object URL into a Blob. */
export async function toStoredProject(
  doc: EditorDoc,
  name: string,
  thumbnail: string,
  scene: StoredScene,
  printFile: File | null,
  id: string = crypto.randomUUID(),
): Promise<StoredProject> {
  const { artwork, ...rest } = doc;
  const blobs: StoredProject['artwork'] = {};
  for (const [face, url] of Object.entries(artwork)) {
    if (url) blobs[face as FaceKey] = await (await fetch(url)).blob();
  }
  return { id, name, updatedAt: Date.now(), thumbnail, doc: rest, artwork: blobs, scene, ...(printFile ? { printFile } : {}) };
}
