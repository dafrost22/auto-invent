import { join } from 'node:path';
import { MemoryManager, type Model } from '@strands-agents/sdk';
import { LocalFileStorage } from '@strands-agents/sdk/storage';
import { FileMemoryStore } from '@strands-agents/sdk/vended-memory-stores/file-memory-store';
import { HOME } from '../config';

const STORE = 'attendee';
const PREFIX = `memory/${STORE}/`;

export type MemoryItem = { key: string; topic: string; facts: string[] };

/**
 * The attendee's local memory: durable facts auto:Invent learns during the week (preferences,
 * people to meet, what they liked or skipped, changes they made), kept as plain markdown files
 * under ~/.auto-invent/strands/memory/attendee/ via the Strands FileMemoryStore. Nothing here
 * leaves the machine; the attendee can read and delete every entry in Settings.
 */
export class AttendeeMemory {
  readonly baseDir: string;
  private readonly storage: LocalFileStorage;
  readonly store: FileMemoryStore;

  constructor(mode: 'real' | 'demo', home = HOME) {
    this.baseDir = join(home, mode === 'demo' ? 'strands-demo' : 'strands');
    this.storage = new LocalFileStorage(this.baseDir);
    this.store = new FileMemoryStore({
      name: STORE,
      description:
        "Durable facts about this attendee for re:Invent week: preferences (walking, pace, formats, levels), people and meetings, sessions they loved or skipped, and changes they've made to their plan.",
      writable: true,
      storage: this.storage,
      maxSearchResults: 6,
    });
  }

  /**
   * The Strands memory plugin for an agent: `search_memory` / `add_memory` tools, relevant
   * memories injected into each user turn, and (with a model) automatic fact extraction.
   */
  manager(extractionModel?: Model): MemoryManager {
    const store = extractionModel
      ? new FileMemoryStore({
          name: STORE,
          description: this.store.description ?? '',
          writable: true,
          storage: this.storage,
          maxSearchResults: 6,
          extraction: {
            model: extractionModel,
            systemPrompt:
              'Extract durable facts about the attendee that will help plan their AWS re:Invent week: preferences about walking, transport, pace, session formats and levels; people or companies they want to meet; commitments; sessions or topics they loved or disliked. ' +
              'Never store resume text, contact details, access tokens or anything sensitive. Skip small talk and one-off questions.',
          },
        })
      : this.store;
    return new MemoryManager({ stores: [store], addToolConfig: true, injection: { maxEntries: 6 } });
  }

  /** Programmatic memory from app events (check-offs, notes, applied changes). */
  async remember(topic: string, fact: string): Promise<void> {
    const clean = fact.replace(/\s+/g, ' ').trim().slice(0, 400);
    if (!clean) return;
    await this.store.add(`# ${topic}\n- ${clean}`);
  }

  async search(query: string, max = 6) {
    return this.store.search(query, { maxSearchResults: max });
  }

  async list(): Promise<MemoryItem[]> {
    const keys = (await this.storage.list(PREFIX)).filter((k) => k.endsWith('.md'));
    const out: MemoryItem[] = [];
    for (const key of keys.sort()) {
      const raw = await this.storage.read(key);
      if (!raw) continue;
      const text = new TextDecoder().decode(raw);
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      const topic = (lines.find((l) => l.startsWith('#')) ?? key.slice(PREFIX.length)).replace(/^#+\s*/, '');
      const facts = lines.filter((l) => !l.startsWith('#')).map((l) => l.replace(/^[-*]\s*/, ''));
      out.push({ key: key.slice(PREFIX.length), topic, facts });
    }
    return out;
  }

  async forget(key: string): Promise<void> {
    if (key.includes('..') || key.includes('/')) throw new Error('Bad memory key');
    await this.storage.delete(`${PREFIX}${key}`);
  }

  async forgetAll(): Promise<void> {
    for (const k of await this.storage.list(PREFIX)) await this.storage.delete(k);
  }
}
