export type ErrorCode =
  | 'VALIDATION_FAILED' | 'NOT_AUTHENTICATED' | 'INVALID_CREDENTIALS' | 'FORBIDDEN_ROLE'
  | 'QUOTA_BOARDS' | 'QUOTA_MEMBERS' | 'FEATURE_NOT_IN_PLAN' | 'NOT_FOUND' | 'INVITE_NOT_FOUND'
  | 'EMAIL_TAKEN' | 'SLUG_TAKEN' | 'LAST_OWNER' | 'RECAP_NOT_READY' | 'NUDGE_LIMIT' | 'INTERNAL';

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400, NOT_AUTHENTICATED: 401, INVALID_CREDENTIALS: 401, FORBIDDEN_ROLE: 403,
  QUOTA_BOARDS: 403, QUOTA_MEMBERS: 403, FEATURE_NOT_IN_PLAN: 403, NOT_FOUND: 404, INVITE_NOT_FOUND: 404,
  EMAIL_TAKEN: 409, SLUG_TAKEN: 409, LAST_OWNER: 409, RECAP_NOT_READY: 409, NUDGE_LIMIT: 429, INTERNAL: 500,
};

const DEFAULT_MESSAGE: Partial<Record<ErrorCode, string>> = {
  NOT_AUTHENTICATED: 'Kamu perlu masuk dulu.',
  INVALID_CREDENTIALS: 'Email atau password salah.',
  FORBIDDEN_ROLE: 'Role kamu belum bisa melakukan ini.',
  NOT_FOUND: 'Data tidak ditemukan.',
  INVITE_NOT_FOUND: 'Kode undangan tidak ditemukan.',
  EMAIL_TAKEN: 'Email ini sudah terdaftar.',
  SLUG_TAKEN: 'Slug ini sudah dipakai organisasi lain.',
  QUOTA_BOARDS: 'Kuota board paket ini sudah penuh.',
  QUOTA_MEMBERS: 'Kuota anggota paket ini sudah penuh.',
  RECAP_NOT_READY: 'Rekap terbuka setelah hari H atau setelah board diarsipkan.',
  INTERNAL: 'Ada yang error di server. Coba lagi sebentar.',
};

/** Catatan activity log yang ditulis walaupun transaksi utamanya dibatalkan. */
export interface Audit { action: string; targetType?: string; targetId?: string; meta?: Record<string, unknown>; }

export class ApiError extends Error {
  status: number;
  constructor(public code: ErrorCode, message?: string, public details?: Record<string, unknown>, public audit?: Audit) {
    super(message ?? DEFAULT_MESSAGE[code] ?? code);
    this.status = STATUS[code];
  }
}

/** Terjemahkan error PostgreSQL ke ApiError sesuai kontrak API. */
export function fromPg(err: any): ApiError | null {
  if (!err || typeof err.code !== 'string') return null;
  switch (err.code) {
    case 'P0001': // RAISE EXCEPTION dari trigger/fungsi
      if (['QUOTA_BOARDS', 'QUOTA_MEMBERS', 'INVITE_NOT_FOUND', 'NOT_AUTHENTICATED'].includes(err.message)) {
        return new ApiError(err.message as ErrorCode, undefined, undefined,
          err.message.startsWith('QUOTA') ? { action: 'quota.blocked', meta: { code: err.message } } : undefined);
      }
      return null;
    case '23505': // unique
      if (String(err.constraint).includes('email')) return new ApiError('EMAIL_TAKEN');
      if (String(err.constraint).includes('slug')) return new ApiError('SLUG_TAKEN');
      return new ApiError('VALIDATION_FAILED', 'Data ini sudah ada.');
    case '23503': // foreign key: misalnya assignee bukan anggota tenant ini
      return new ApiError('VALIDATION_FAILED', 'Data yang dirujuk tidak ada di organisasi ini.');
    case '23514': // check constraint
      return new ApiError('VALIDATION_FAILED');
    case '22P02': // uuid tidak valid di URL
      return new ApiError('NOT_FOUND');
    case '42501': // pelanggaran Row Level Security
      return new ApiError('NOT_FOUND', undefined, undefined, { action: 'access.denied', meta: { reason: 'rls' } });
    default:
      return null;
  }
}
