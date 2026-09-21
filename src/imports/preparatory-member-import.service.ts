import { Injectable } from '@nestjs/common'
import { DomainError } from '../common/errors/domain-error'
import { type AdminMemberActor, MembersService } from '../members/members.service'
import { PrismaService } from '../prisma/prisma.service'

interface ImportActor extends AdminMemberActor {
  requestId: string
}

type ImportMode = 'dry-run' | 'commit'
type RowStatus = 'ready' | 'created' | 'duplicate' | 'invalid' | 'failed'

interface PreparedRow {
  rowNumber: number
  studentId: string
  name: string
  grade: string
  className: string
  status: RowStatus
  code?: string
  message?: string
}

@Injectable()
export class PreparatoryMemberImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly members: MembersService,
  ) {}

  async dryRun(actor: ImportActor, csv: string) {
    await this.assertLiveOwner(actor.id)
    const rows = await this.prepare(csv)
    return importReport('dry-run', rows)
  }

  async commit(actor: ImportActor, csv: string) {
    await this.assertLiveOwner(actor.id)
    const rows = await this.prepare(csv)
    for (const row of rows) {
      if (row.status !== 'ready') continue
      try {
        await this.members.createImportedPreparatoryMember(actor, row)
        row.status = 'created'
      } catch (error) {
        if (error instanceof DomainError && error.code === 'ACCOUNT_ALREADY_EXISTS') {
          row.status = 'duplicate'
          row.code = 'STUDENT_ID_ALREADY_EXISTS'
          row.message = 'Student ID already exists'
          continue
        }
        row.status = 'failed'
        row.code = 'IMPORT_ROW_FAILED'
        row.message = 'This row could not be imported; retry after resolving the row issue'
      }
    }
    return importReport('commit', rows)
  }

  private async assertLiveOwner(accountId: string): Promise<void> {
    const account = await this.prisma.account.findUnique({
      where: { id: accountId },
      select: { status: true, adminLevel: true },
    })
    if (!account || account.status !== 'ENABLED' || account.adminLevel !== 'OWNER') {
      throw new DomainError('OWNER_PERMISSION_REQUIRED', 'Owner permission is required', 403)
    }
  }

  private async prepare(csv: string): Promise<PreparedRow[]> {
    assertImportTextSafe(csv)
    const records = parseCsv(csv)
    if (records.length < 2) throw new DomainError('CSV_ROWS_REQUIRED', 'CSV must include a header and at least one data row', 422)
    const headers = records[0].map((header) => header.trim())
    const headerIndex = new Map(headers.map((header, index) => [header, index]))
    const requiredHeaders = ['studentId', 'name', 'grade', 'className']
    if (requiredHeaders.some((header) => !headerIndex.has(header)) || headers.length !== requiredHeaders.length) {
      throw new DomainError('CSV_HEADER_INVALID', 'CSV headers must be studentId,name,grade,className', 422)
    }
    const dataRows = records.slice(1)
      .map((record, index) => ({ record, rowNumber: index + 2 }))
      .filter(({ record }) => record.some((cell) => cell.trim() !== ''))
    if (dataRows.length > 1_000) throw new DomainError('CSV_ROW_LIMIT_EXCEEDED', 'A single import supports at most 1000 rows', 422)

    const rawStudentIds = dataRows
      .map(({ record }) => field(record, headerIndex, 'studentId'))
      .filter((studentId) => /^\d{6,20}$/.test(studentId))
    const existing = new Set((await this.prisma.person.findMany({
      where: { studentId: { in: [...new Set(rawStudentIds)] } },
      select: { studentId: true },
    })).map((person) => person.studentId))
    const seen = new Set<string>()

    return dataRows.map(({ record, rowNumber }) => {
      const row: PreparedRow = {
        rowNumber,
        studentId: field(record, headerIndex, 'studentId'),
        name: field(record, headerIndex, 'name'),
        grade: field(record, headerIndex, 'grade'),
        className: field(record, headerIndex, 'className'),
        status: 'ready',
      }
      if (record.length !== requiredHeaders.length) {
        return {
          ...row,
          status: 'invalid',
          code: 'CSV_COLUMN_COUNT_INVALID',
          message: `CSV rows must contain exactly ${requiredHeaders.length} values`,
        }
      }
      const validation = validate(row)
      if (validation) return { ...row, status: 'invalid', ...validation }
      if (seen.has(row.studentId)) {
        return { ...row, status: 'duplicate', code: 'DUPLICATE_STUDENT_ID_IN_FILE', message: 'Student ID repeats in this CSV file' }
      }
      seen.add(row.studentId)
      if (existing.has(row.studentId)) {
        return { ...row, status: 'duplicate', code: 'STUDENT_ID_ALREADY_EXISTS', message: 'Student ID already exists' }
      }
      return row
    })
  }
}

const field = (record: string[], headerIndex: Map<string, number>, name: string): string => record[headerIndex.get(name)!]?.trim() ?? ''

const validate = (row: Pick<PreparedRow, 'studentId' | 'name' | 'grade' | 'className'>): Pick<PreparedRow, 'code' | 'message'> | undefined => {
  if (!/^\d{6,20}$/.test(row.studentId)) return { code: 'INVALID_STUDENT_ID', message: 'Student ID must contain 6 to 20 digits' }
  if ([row.name, row.grade, row.className].some((value) => hasInvalidImportText(value))) return { code: 'INVALID_TEXT_ENCODING', message: 'Name, grade and class name must contain valid UTF-8 text' }
  if (row.name.length < 2 || row.name.length > 50) return { code: 'INVALID_NAME', message: 'Name must contain 2 to 50 characters' }
  if (row.grade.length < 2 || row.grade.length > 20) return { code: 'INVALID_GRADE', message: 'Grade must contain 2 to 20 characters' }
  if (row.className.length < 2 || row.className.length > 100) return { code: 'INVALID_CLASS_NAME', message: 'Class name must contain 2 to 100 characters' }
  return undefined
}

const hasInvalidImportText = (value: string): boolean => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFD]/u.test(value)

const assertImportTextSafe = (csv: string): void => {
  if (hasInvalidImportText(csv)) {
    throw new DomainError('CSV_TEXT_ENCODING_INVALID', 'CSV contains invalid or replacement characters; export it as strict UTF-8 and retry', 422)
  }
}

const importReport = (mode: ImportMode, rows: PreparedRow[]) => ({
  mode,
  totalRows: rows.length,
  readyRows: rows.filter((row) => row.status === 'ready').length,
  createdRows: rows.filter((row) => row.status === 'created').length,
  duplicateRows: rows.filter((row) => row.status === 'duplicate').length,
  invalidRows: rows.filter((row) => row.status === 'invalid').length,
  failedRows: rows.filter((row) => row.status === 'failed').length,
  rows: rows.map(({ rowNumber, studentId, status, code, message }) => ({
    rowNumber,
    studentId,
    status,
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
  })),
})

const parseCsv = (input: string): string[][] => {
  const source = input.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
        cell += '"'
        index += 1
      } else {
        quoted = !quoted
      }
      continue
    }
    if (!quoted && character === ',') {
      row.push(cell)
      cell = ''
      continue
    }
    if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && source[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      continue
    }
    cell += character
  }
  if (quoted) throw new DomainError('CSV_PARSE_FAILED', 'CSV contains an unclosed quoted value', 422)
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}
