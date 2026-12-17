/**
 * The Teros Station's Data Store, over the Teros database and volumes.
 *
 * - Documents live in the existing `agent_app_storage_{collection}`
 *   collections, one MongoDB document per Storage document, with the app's
 *   fields at the top level (as Teros has always kept them) next to
 *   `workspaceId`, `_stationId`, `_installationId` and `_documentId`.
 * - Objects: metadata in `agent_app_objects` (with `workspaceId` and
 *   `_stationId`), bytes under the Objects directory
 *   (`AGENT_APPS_OBJECT_STORAGE_PATH`).
 * - The Volume is the Workspace's Teros volume: see `TerosVolumeStore`.
 *
 * Documents and Objects the Station did not write (no `_stationId`) are
 * invisible to it.
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { StorageDocument } from '@agentapps/protocol';
import {
  type DataStore,
  type DocumentsStore,
  type InstallationDataScope,
  type ObjectScope,
  type ObjectsStore,
  STORAGE_DEFAULT_LIMIT,
  STORAGE_MAX_LIMIT,
  type StoragePage,
  type StorageQuery,
  type StoredObjectMeta,
  type VolumeStore,
} from '@agentapps/station';
import { type Db, type Document, type Filter, ObjectId } from 'mongodb';
import { COLLECTIONS } from '../../backend/src/db/collections';
import { ensureAgentAppStationStorageIndexes, ensureIndexesFor } from '../../backend/src/db/indexes';
import { TerosVolumeStore } from './teros-volume-store';

/** Collection names as Teros has always accepted them. */
const COLLECTION_PATTERN = /^[a-zA-Z0-9_]{1,64}$/;

/** Fields the store keeps next to an app's own. `workspaceId` is the only one without `_`. */
const SCOPE_FIELD = 'workspaceId';

function storageCollection(collection: string): string {
  if (!COLLECTION_PATTERN.test(collection)) {
    throw new Error(
      `Invalid collection name: '${collection}'. Only letters, digits and underscore, 1-64 chars.`,
    );
  }
  return `agent_app_storage_${collection}`;
}

/**
 * The app's fields: keys starting with `_` are the store's (dropped, as in
 * every Storage backend), and `workspaceId` is refused, because in Teros it
 * names the Workspace a document belongs to.
 */
function appFields(document: StorageDocument, what: string): StorageDocument {
  const out: StorageDocument = {};
  for (const [key, value] of Object.entries(document)) {
    if (key === SCOPE_FIELD) {
      throw new Error(`'${SCOPE_FIELD}' is reserved in Teros and cannot be used in a ${what}`);
    }
    if (!key.startsWith('_')) out[key] = value;
  }
  return out;
}

function stored(doc: Document): StorageDocument {
  const out: StorageDocument = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key !== SCOPE_FIELD && !key.startsWith('_')) out[key] = value;
  }
  return out;
}

function scopeFilter(scope: InstallationDataScope): Filter<Document> {
  return {
    workspaceId: scope.workspaceId,
    _stationId: scope.stationId,
    _installationId: scope.installationId,
  };
}

function decodeCursor(cursor: string): ObjectId {
  const hex = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!ObjectId.isValid(hex) || hex.length !== 24) throw new Error('Invalid cursor');
  return new ObjectId(hex);
}

/**
 * Documents of the Teros Station in the `agent_app_storage_*` collections.
 *
 * @spec AASTN-REQ-3
 */
export class MongoDocumentsStore implements DocumentsStore {
  private readonly indexed = new Set<string>();

  constructor(private readonly db: Db) {}

  private async collection(collection: string, write: boolean) {
    const name = storageCollection(collection);
    if (write && !this.indexed.has(name)) {
      await ensureAgentAppStationStorageIndexes(this.db, name);
      this.indexed.add(name);
    }
    return this.db.collection(name);
  }

  async put(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
    document: StorageDocument,
  ): Promise<void> {
    const fields = appFields(document, 'document');
    const col = await this.collection(collection, true);
    const key = { ...scopeFilter(scope), _documentId: documentId };
    await col.replaceOne(key, { ...fields, ...key, _updatedAt: new Date() }, { upsert: true });
  }

  async get(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
  ): Promise<StorageDocument | null> {
    const col = await this.collection(collection, false);
    const doc = await col.findOne({ ...scopeFilter(scope), _documentId: documentId });
    return doc ? stored(doc) : null;
  }

  async query(
    scope: InstallationDataScope,
    collection: string,
    query: StorageQuery = {},
  ): Promise<StoragePage> {
    const col = await this.collection(collection, false);
    const filter: Filter<Document> = { ...scopeFilter(scope) };
    for (const [key, value] of Object.entries(query.filter ?? {})) {
      if (key === SCOPE_FIELD) {
        throw new Error(`'${SCOPE_FIELD}' is reserved in Teros and cannot be used in a filter`);
      }
      // Equality on top-level fields only; `_` fields are the store's.
      if (!key.startsWith('_')) filter[key] = { $eq: value };
    }
    if (query.cursor) filter._id = { $gt: decodeCursor(query.cursor) };
    const limit = Math.min(query.limit ?? STORAGE_DEFAULT_LIMIT, STORAGE_MAX_LIMIT);
    const docs = await col
      .find(filter)
      .sort({ _id: 1 })
      .limit(limit + 1)
      .toArray();
    const page: StoragePage = { documents: docs.slice(0, limit).map(stored) };
    if (docs.length > limit) {
      page.nextCursor = Buffer.from(docs[limit - 1]._id.toHexString()).toString('base64url');
    }
    return page;
  }

  async update(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
    patch: StorageDocument,
  ): Promise<StorageDocument | null> {
    const fields = appFields(patch, 'patch');
    const col = await this.collection(collection, false);
    const doc = await col.findOneAndUpdate(
      { ...scopeFilter(scope), _documentId: documentId },
      { $set: { ...fields, _updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    return doc ? stored(doc) : null;
  }

  async delete(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
  ): Promise<boolean> {
    const col = await this.collection(collection, false);
    await col.deleteOne({ ...scopeFilter(scope), _documentId: documentId });
    return true;
  }
}

export const KEYED_DOCUMENTS_COLLECTION = 'agent_app_documents';

function keyOf(scope: InstallationDataScope, collection: string): Filter<Document> {
  storageCollection(collection);
  return {
    workspaceId: scope.workspaceId,
    stationId: scope.stationId,
    installationId: scope.installationId,
    collection,
  };
}

function keyedFields(doc: Document | null): StorageDocument | null {
  return doc ? stored((doc.data ?? {}) as Document) : null;
}

export class MongoKeyedDocumentsStore implements DocumentsStore {
  constructor(private readonly db: Db) {}

  private get documents() {
    return this.db.collection(KEYED_DOCUMENTS_COLLECTION);
  }

  async ensureIndexes(): Promise<void> {
    await this.documents.createIndex(
      { workspaceId: 1, stationId: 1, installationId: 1, collection: 1, id: 1 },
      { unique: true, name: 'workspaceId_1_stationId_1_installationId_1_collection_1_id_1' },
    );
  }

  async put(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
    document: StorageDocument,
  ): Promise<void> {
    const data = appFields(document, 'document');
    const key = { ...keyOf(scope, collection), id: documentId };
    await this.documents.replaceOne(key, { ...key, data, updatedAt: new Date() }, { upsert: true });
  }

  async get(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
  ): Promise<StorageDocument | null> {
    return keyedFields(await this.documents.findOne({ ...keyOf(scope, collection), id: documentId }));
  }

  async query(
    scope: InstallationDataScope,
    collection: string,
    query: StorageQuery = {},
  ): Promise<StoragePage> {
    const filter: Filter<Document> = keyOf(scope, collection);
    for (const [key, value] of Object.entries(query.filter ?? {})) {
      if (key === SCOPE_FIELD) {
        throw new Error(`'${SCOPE_FIELD}' is reserved in Teros and cannot be used in a filter`);
      }
      if (!key.startsWith('_')) filter[`data.${key}`] = { $eq: value };
    }
    if (query.cursor) filter._id = { $gt: decodeCursor(query.cursor) };
    const limit = Math.min(query.limit ?? STORAGE_DEFAULT_LIMIT, STORAGE_MAX_LIMIT);
    const docs = await this.documents
      .find(filter)
      .sort({ _id: 1 })
      .limit(limit + 1)
      .toArray();
    const page: StoragePage = {
      documents: docs.slice(0, limit).map((doc) => keyedFields(doc) as StorageDocument),
    };
    if (docs.length > limit) {
      page.nextCursor = Buffer.from(docs[limit - 1]._id.toHexString()).toString('base64url');
    }
    return page;
  }

  async update(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
    patch: StorageDocument,
  ): Promise<StorageDocument | null> {
    const fields = appFields(patch, 'patch');
    const set: Document = { updatedAt: new Date() };
    for (const [key, value] of Object.entries(fields)) set[`data.${key}`] = value;
    return keyedFields(
      await this.documents.findOneAndUpdate(
        { ...keyOf(scope, collection), id: documentId },
        { $set: set },
        { returnDocument: 'after' },
      ),
    );
  }

  async delete(
    scope: InstallationDataScope,
    collection: string,
    documentId: string,
  ): Promise<boolean> {
    await this.documents.deleteOne({ ...keyOf(scope, collection), id: documentId });
    return true;
  }
}

/** A path segment from an id; refuses what could leave the directory. */
function segment(id: string): string {
  if (id === '' || id === '.' || id === '..' || /[/\\\0]/.test(id)) {
    throw new Error(`Not usable as a path segment: ${JSON.stringify(id)}`);
  }
  return id;
}

/**
 * Objects of the Teros Station: metadata in `agent_app_objects`, bytes under
 * `{objectStoragePath}/stations/{stationId}/{workspaceId}/{installationId}/{objectId}`.
 *
 * @spec AASTN-REQ-3
 */
export class MongoObjectsStore implements ObjectsStore {
  constructor(
    private readonly db: Db,
    private readonly objectStoragePath: string,
  ) {}

  private get objects() {
    return this.db.collection(COLLECTIONS.agentAppObjects);
  }

  private static meta(doc: Document): StoredObjectMeta {
    const { _id, _stationId, path, ...meta } = doc;
    return meta as StoredObjectMeta;
  }

  async put(scope: ObjectScope, meta: StoredObjectMeta, data: Buffer): Promise<void> {
    const path = join(
      this.objectStoragePath,
      'stations',
      segment(scope.stationId),
      segment(scope.workspaceId),
      segment(scope.installationId),
      segment(meta.objectId),
    );
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
    await this.objects.insertOne({
      ...meta,
      workspaceId: scope.workspaceId,
      installationId: scope.installationId,
      _stationId: scope.stationId,
      path,
    });
  }

  async describe(stationId: string, objectId: string): Promise<StoredObjectMeta | null> {
    const doc = await this.objects.findOne({ _stationId: stationId, objectId });
    return doc ? MongoObjectsStore.meta(doc) : null;
  }

  async read(stationId: string, objectId: string): Promise<Buffer | null> {
    const doc = await this.objects.findOne({ _stationId: stationId, objectId });
    if (!doc) return null;
    try {
      return await readFile(doc.path as string);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async delete(scope: ObjectScope, objectId: string): Promise<boolean> {
    const filter = {
      workspaceId: scope.workspaceId,
      _stationId: scope.stationId,
      installationId: scope.installationId,
      objectId,
    };
    const doc = await this.objects.findOne(filter);
    if (!doc) return false;
    await rm(doc.path as string, { force: true });
    await this.objects.deleteOne(filter);
    return true;
  }

  async list(scope: ObjectScope): Promise<StoredObjectMeta[]> {
    const docs = await this.objects
      .find({
        workspaceId: scope.workspaceId,
        _stationId: scope.stationId,
        installationId: scope.installationId,
      })
      .toArray();
    return docs.map(MongoObjectsStore.meta);
  }
}

/** What a `MongoDataStore` needs besides the database. */
export interface MongoDataStoreOptions {
  /** Directory of the bytes of Objects (`AGENT_APPS_OBJECT_STORAGE_PATH`). */
  objectStoragePath: string;
  /**
   * The Workspace's volume directory on this machine, known without waiting,
   * for mount mode; `null` when it is not known.
   */
  mountRoot: (workspaceId: string) => string | null;
  stationDb?: Db;
}

/**
 * `DataStore` of `@agentapps/station` over the Teros database and volumes.
 *
 * @spec AASTN-REQ-3
 */
export class MongoDataStore implements DataStore {
  readonly documents: MongoDocumentsStore | MongoKeyedDocumentsStore;
  readonly objects: MongoObjectsStore;
  readonly volume: VolumeStore;
  private readonly own: Db;

  constructor(db: Db, options: MongoDataStoreOptions) {
    this.own = options.stationDb ?? db;
    this.documents = options.stationDb
      ? new MongoKeyedDocumentsStore(options.stationDb)
      : new MongoDocumentsStore(db);
    this.objects = new MongoObjectsStore(this.own, options.objectStoragePath);
    this.volume = new TerosVolumeStore(db, options.mountRoot);
  }

  /** Create the indexes of the static collections (declared in the backend's index registry). */
  async ensureIndexes(): Promise<void> {
    await ensureIndexesFor(this.own, [COLLECTIONS.agentAppObjects]);
    if (this.documents instanceof MongoKeyedDocumentsStore) await this.documents.ensureIndexes();
  }
}
