export type PdfTab = 'pages' | 'split' | 'shrink' | 'searchable' | 'redact'

export const isPdfFile = (f: { mime: string; preview?: string }) =>
  f.mime === 'application/pdf' || f.preview === 'pdf'
