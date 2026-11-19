import { randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ensureCodexRuntimeLock } from '../codex/runtime-lock';

export const ISSUER = 'https://auth.openai.com';
const text = z.string().min(1);
const credentials = z.object({
  accessToken: text.optional(),
  refreshToken: text.optional(),
  idToken: text,
  nonce: text,
  expiresAt: z.number().positive().optional(),
  earliestRefreshAt: z.number().optional(),
  // A returned rotation must be saved before checking its ID token against remote keys.
  verifyAt: z.number().optional(),
  scopes: z.array(text),
});
const registration = z.object({
  id: text,
  clientId: text,
  issuer: z.literal(ISSUER),
  subject: text.optional(),
  email: text.optional(),
  credentials: credentials.optional(),
});
const storedSession = z.object({
  version: z.literal(1),
  hostId: text,
  selectedId: text.optional(),
  accounts: z.array(registration),
});
export type PlanCredentials = z.infer<typeof credentials>;
export type PlanRegistration = z.infer<typeof registration>;
export type StoredPlanSession = z.infer<typeof storedSession>;

export class PlanStore {
  private readonly directory: string;
  private readonly file: string;

  constructor(private readonly baseDir: string) {
    this.directory = join(baseDir, 'auth');
    this.file = join(this.directory, 'session.json');
  }

  read(): StoredPlanSession | undefined {
    try {
      // Namespace the existing single-process vault lock under the plan's own data directory.
      ensureCodexRuntimeLock({ baseDir: this.baseDir });
      accessSync(this.directory, constants.R_OK | constants.W_OK | constants.X_OK);
      let fd: number;
      try {
        fd = openSync(this.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
      try {
        if (!fstatSync(fd).isFile()) throw new Error();
        fchmodSync(fd, 0o600);
        return storedSession.parse(JSON.parse(readFileSync(fd, 'utf8')));
      } finally {
        closeSync(fd);
      }
    } catch {
      // JSON parser errors can include fragments of the credential file.
      throw new Error(
        'ChatGPT plan storage needs a private, writable directory owned by this server.',
      );
    }
  }

  save(session: StoredPlanSession): void {
    const temporary = join(this.directory, '.' + randomUUID() + '.tmp');
    try {
      // All saves follow a locked read. The small, synchronous rename is also the
      // commit point between checking a pending login and publishing its identity.
      writeFileSync(temporary, JSON.stringify(session) + '\n', {
        mode: 0o600,
        flag: 'wx',
        flush: true,
      });
      renameSync(temporary, this.file);
      const dir = openSync(this.directory, constants.O_RDONLY | constants.O_DIRECTORY);
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    } catch {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // The storage error can also prevent removal of the private temporary file.
      }
      throw new Error('The ChatGPT plan registration could not be saved.');
    }
  }
}
