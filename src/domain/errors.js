/** One error type carrying a stable machine code across HTTP, tools, and tests. */
export class WorkbenchError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'WorkbenchError'
    this.code = code
    this.details = details
  }
}

export const fail = (code, message, details) => {
  throw new WorkbenchError(code, message, details)
}

export const notFound = (what, id) => fail('NOT_FOUND', `${what} not found: ${id}`, { id })

export const conflict = (message, details) => fail('CONFLICT', message, details)

export const validation = (message, details) => fail('VALIDATION', message, details)

export const forbidden = (message, details) => fail('FORBIDDEN', message, details)
