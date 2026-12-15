// docs/PLAN-sign.md R1 to R5, at the package's public boundary.
import { execFileSync } from 'node:child_process'
import { createHash, createVerify, generateKeyPairSync, X509Certificate } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import forge from 'node-forge'
import {
  decodePDFRawStream,
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  rgb,
} from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import {
  type AuditEventRecord,
  type ChainedEvent,
  chainAuditEvents,
  createSealIdentity,
  type EnvelopeRecord,
  type FieldRecord,
  findAnswerTooLong,
  makeSealer,
  pdfFingerprint,
  readPdfPages,
  renderCertificate,
  renderSignedPdf,
  type SignerRecord,
  SourceDocumentChangedError,
  verifyAuditChain,
} from '../src/index.ts'
import { createSelfSignedSealIdentity } from '../src/vendor/services/pdf-seal.ts'

const identity = createSealIdentity({ commonName: 'Fieldwork seal', organization: 'Fieldwork' })
const seal = makeSealer(identity, { name: 'Fieldwork', productName: 'Hotsauce' })
const NOW = 1_800_000_000

/**
 * Extract the ByteRange covered bytes and DER-encoded CMS SignedData from a sealed PDF.
 */
function extractSeal(pdf: Uint8Array): {
  covered: Buffer
  der: Buffer
  wholeFile: boolean
  subFilter: string
  appName: string
} {
  const text = Buffer.from(pdf).toString('latin1')
  const range = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(text)
  if (!range) throw new Error('no seal')
  const [a, b, c, d] = range.slice(1).map(Number) as [number, number, number, number]
  const subFilter = /\/SubFilter\s*\/([\w.]+)/.exec(text)?.[1] ?? ''
  const covered = Buffer.concat([
    Buffer.from(pdf.subarray(a, a + b)),
    Buffer.from(pdf.subarray(c, c + d)),
  ])
  const hex = text.slice(a + b + 1, c - 1)
  const slot = Buffer.from(hex, 'hex')
  // The slot is zero-padded; the DER header says where the signature ends.
  const first = slot[1] ?? 0
  const lengthBytes = first < 0x80 ? 0 : first & 0x7f
  const length = lengthBytes === 0 ? first : slot.readUIntBE(2, lengthBytes)
  const der = slot.subarray(0, 2 + lengthBytes + length)
  const wholeFile = a === 0 && c + d === pdf.byteLength
  const appName = /\/App\s*<<\s*\/Name\s*\/([\w.]+)/.exec(text)?.[1] ?? ''
  return { covered, der, wholeFile, subFilter, appName }
}

/**
 * Checks a PDF's one seal the way a reader does: the digest over the ByteRange matches the
 * signed attributes, and the signature over those attributes verifies with the certificate
 * (works for both ECDSA P-256 and RSA certificates).
 */
function checkSeal(
  pdf: Uint8Array,
  certificatePem = identity.certificatePem,
): { ok: boolean; wholeFile: boolean; subFilter: string; appName: string; sigAlgOid: string } {
  const { covered, der, wholeFile, subFilter, appName } = extractSeal(pdf)
  // ContentInfo { contentType, [0] SignedData }
  const outer = forge.asn1.fromDer(der.toString('binary'))
  const contentWrapper = (outer.value as forge.asn1.Asn1[])[1]
  const signedData = (contentWrapper?.value as forge.asn1.Asn1[] | undefined)?.[0]
  const sdFields = (signedData?.value as forge.asn1.Asn1[] | undefined) ?? []
  const signerInfos = (sdFields[sdFields.length - 1]?.value as forge.asn1.Asn1[] | undefined) ?? []
  const signerInfo = (signerInfos[0]?.value as forge.asn1.Asn1[] | undefined) ?? []
  // SignerInfo: version, sid, digestAlgorithm, [0] signedAttrs, signatureAlgorithm, signature
  const signedAttrsNode = signerInfo[3]
  const sigAlgNode = signerInfo[4]
  const sigNode = signerInfo[5]
  if (!signedAttrsNode || !sigAlgNode || !sigNode) throw new Error('malformed SignerInfo')
  const attrs = signedAttrsNode.value as forge.asn1.Asn1[]
  const sigAlgFirst = (sigAlgNode.value as forge.asn1.Asn1[])[0]
  if (!sigAlgFirst) throw new Error('missing signatureAlgorithm OID')
  const sigAlgOid = forge.asn1.derToOid(sigAlgFirst.value as string)
  const sigValue = Buffer.from(sigNode.value as string, 'binary')

  const digestAttr = attrs.find(
    (attr) =>
      forge.asn1.derToOid((attr.value as forge.asn1.Asn1[])[0]?.value as string) ===
      forge.pki.oids.messageDigest,
  )
  const digestSet = (digestAttr?.value as forge.asn1.Asn1[] | undefined)?.[1]
  const digestValue = (digestSet?.value as forge.asn1.Asn1[] | undefined)?.[0]?.value
  const digest = Buffer.from(typeof digestValue === 'string' ? digestValue : '', 'binary').toString(
    'hex',
  )
  const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs)
  const signedAttrsDer = Buffer.from(forge.asn1.toDer(set).getBytes(), 'binary')
  // Checked against the install's own certificate, not the one the PDF carries.
  const cert = new X509Certificate(certificatePem)
  let signatureOk = false
  try {
    signatureOk = createVerify('sha256').update(signedAttrsDer).verify(cert.publicKey, sigValue)
  } catch {
    // Reject mismatched keys/algorithms cleanly.
  }
  const digestOk = digest === createHash('sha256').update(covered).digest('hex')
  return { ok: signatureOk && digestOk && wholeFile, wholeFile, subFilter, appName, sigAlgOid }
}

async function sourcePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc
    .addPage([612, 792])
    .drawRectangle({ x: 50, y: 50, width: 100, height: 20, color: rgb(0.9, 0.9, 0.9) })
  doc.addPage([612, 792])
  return doc.save()
}

/** A one-pixel PNG, standing in for a drawn signature. */
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
)

function records(source: Uint8Array) {
  const envelope: EnvelopeRecord = {
    completedAt: NOW,
    createdAt: NOW - 500,
    declinedAt: null,
    evidenceKey: null,
    id: 'env-1',
    pageCount: 2,
    sentAt: NOW - 400,
    signedPdfKey: null,
    sourcePdfFilename: 'offer.pdf',
    sourcePdfHash: pdfFingerprint(source),
    sourcePdfKey: 'files/offer.pdf',
    sourcePdfSizeBytes: source.byteLength,
    status: 'completed',
    title: 'Offer letter, Zoë Ångström',
    updatedAt: NOW,
    userId: 'member-1',
    voidedAt: null,
  }
  const signer = (id: string, name: string, email: string, order: number): SignerRecord => ({
    createdAt: NOW - 500,
    email,
    id,
    name,
    signedAt: NOW - 100,
    signOrder: order,
    status: 'signed',
    updatedAt: NOW - 100,
  })
  const signers = [
    signer('s-1', 'Zoë Ångström', 'zoe@example.com', 1),
    signer('s-2', 'Maya Ortiz', 'maya@example.com', 2),
  ]
  const base = {
    createdAt: NOW - 500,
    envelopeId: envelope.id,
    height: 0.05,
    page: 1,
    required: true,
    submittedAt: NOW - 100,
    updatedAt: NOW - 100,
    width: 0.3,
    x: 0.1,
  }
  const fields: FieldRecord[] = [
    {
      ...base,
      id: 'f-1',
      signerId: 's-1',
      type: 'signature',
      inputMethod: 'typed',
      value: 'Zoë Ångström',
      y: 0.1,
    },
    {
      ...base,
      id: 'f-2',
      signerId: 's-2',
      type: 'signature',
      inputMethod: 'drawn',
      imageKey: 'sig-maya',
      y: 0.2,
    },
    { ...base, id: 'f-3', signerId: 's-1', type: 'date', value: '2026-11-16', y: 0.3 },
    {
      ...base,
      id: 'f-4',
      signerId: 's-1',
      type: 'text',
      value: 'Санкт-Петербург',
      y: 0.4,
      page: 2,
    },
    { ...base, id: 'f-5', signerId: 's-2', type: 'checkbox', checked: true, y: 0.5, width: 0.04 },
  ]
  const auditEvents: AuditEventRecord[] = [
    {
      actorEmail: 'zoe@example.com',
      actorType: 'signer',
      createdAt: NOW - 100,
      envelopeId: envelope.id,
      event: 'signed',
      id: 'ev-1',
      ipAddress: '203.0.113.7',
      metadata: { signerEmail: 'zoe@example.com', signerId: 's-1', signerName: 'Zoë Ångström' },
      userAgent: 'Mozilla/5.0 (Macintosh)',
    },
  ]
  return { envelope, signers, fields, auditEvents }
}

async function textOf(pdf: Uint8Array): Promise<string> {
  const { getDocumentProxy } = await import('unpdf')
  const doc = await getDocumentProxy(new Uint8Array(pdf))
  const pages: string[] = []
  for (let n = 1; n <= doc.numPages; n += 1) {
    const content = await (await doc.getPage(n)).getTextContent()
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '))
  }
  return pages.join('\n').replace(/\s+/g, ' ')
}

describe('R1 createSealIdentity', () => {
  it('makes an ECDSA P-256 key and a self-signed certificate valid for 20 years', () => {
    const cert = new X509Certificate(identity.certificatePem)
    expect(identity.privateKeyPem).toMatch(/PRIVATE KEY/)
    expect(identity.certificateChainPem).toEqual([identity.certificatePem])
    expect(cert.publicKey.asymmetricKeyType).toBe('ec')
    expect(cert.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1')
    expect(cert.verify(cert.publicKey)).toBe(true)
    expect(cert.subject).toContain('CN=Fieldwork seal')
    expect(cert.subject).toContain('O=Fieldwork')
    expect(cert.issuer).toBe(cert.subject)
    const years =
      new Date(cert.validTo).getUTCFullYear() - new Date(cert.validFrom).getUTCFullYear()
    expect(years).toBe(20)
  })
})

describe('R2 makeSealer', () => {
  it('seals the whole file with ECDSA P-256, and a changed or added byte breaks the seal', async () => {
    const doc = await PDFDocument.create()
    doc.addPage()
    const sealed = await seal(doc, 'signed-document')
    expect(checkSeal(sealed)).toMatchObject({
      ok: true,
      wholeFile: true,
      subFilter: 'ETSI.CAdES.detached',
      sigAlgOid: '1.2.840.10045.4.3.2', // ecdsa-with-SHA256
    })

    // Cross-check the detached CMS SignedData with OpenSSL when installed.
    const { covered, der } = extractSeal(sealed)
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'hotsauce-cms-'))
    try {
      const sigFile = path.join(tmp, 'sig.der')
      const dataFile = path.join(tmp, 'data.bin')
      const certFile = path.join(tmp, 'cert.pem')
      writeFileSync(sigFile, der)
      writeFileSync(dataFile, covered)
      writeFileSync(certFile, identity.certificatePem)
      execFileSync('openssl', [
        'cms',
        '-verify',
        '-binary',
        '-inform',
        'DER',
        '-in',
        sigFile,
        '-content',
        dataFile,
        '-CAfile',
        certFile,
        '-purpose',
        'any',
        '-no_check_time',
        '-out',
        path.join(tmp, 'out.bin'),
      ])
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }

    const tampered = Uint8Array.from(sealed)
    tampered[20] = tampered[20] === 0x41 ? 0x42 : 0x41
    expect(checkSeal(tampered).ok).toBe(false)

    const appended = new Uint8Array([...sealed, ...Buffer.from('\n% added later\n')])
    expect(checkSeal(appended)).toMatchObject({ ok: false, wholeFile: false })
  })

  it('continues to seal and verify with legacy RSA-2048 identities', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
      publicKeyEncoding: { format: 'pem', type: 'spki' },
    })
    const rsaId = createSelfSignedSealIdentity({
      commonName: 'Legacy RSA seal',
      privateKeyPem: privateKey,
      publicKeyPem: publicKey,
    })
    const rsaSealer = makeSealer(rsaId, { name: 'Legacy', productName: 'Hotsauce' })
    const doc = await PDFDocument.create()
    doc.addPage()
    const sealed = await rsaSealer(doc, 'signed-document')
    expect(checkSeal(sealed, rsaId.certificatePem)).toMatchObject({
      ok: true,
      wholeFile: true,
      subFilter: 'ETSI.CAdES.detached',
      sigAlgOid: '1.2.840.113549.1.1.11', // sha256WithRSAEncryption
    })
  })

  it("does not verify against another install's certificate", async () => {
    const doc = await PDFDocument.create()
    doc.addPage()
    const sealed = await seal(doc, 'certificate')
    const other = createSealIdentity({ commonName: 'Someone else' })
    expect(checkSeal(sealed, other.certificatePem).ok).toBe(false)
  })
})

describe('R3 renderSignedPdf', () => {
  it('stamps every filled field and seals the result', async () => {
    const source = await sourcePdf()
    const r = records(source)
    const signed = await renderSignedPdf(
      {
        source,
        envelope: r.envelope,
        signers: r.signers,
        fields: r.fields,
        images: new Map([['sig-maya', PNG]]),
      },
      seal,
    )
    expect(checkSeal(signed).ok).toBe(true)
    const text = await textOf(signed)
    expect(text).toContain('Zoë Ångström')
    expect(text).toContain('2026-11-16')
    expect(text).toContain('Санкт-Петербург')
    expect((await PDFDocument.load(signed)).getPageCount()).toBe(2)

    // The drawn signature is an image on page 1, and the ticked checkbox adds drawing there.
    const without = (id: string) =>
      renderSignedPdf(
        {
          source,
          envelope: r.envelope,
          signers: r.signers,
          fields: r.fields.filter((f) => f.id !== id),
          images: new Map([['sig-maya', PNG]]),
        },
        seal,
      )
    const pageOps = async (pdf: Uint8Array) => {
      const page = (await PDFDocument.load(pdf)).getPage(0)
      const resources = page.node.Resources()
      const xobjects = resources?.lookup(PDFName.of('XObject'), PDFDict)
      const images = (xobjects?.keys() ?? []).length
      const contents = page.node.Contents()
      const streams =
        contents instanceof PDFArray
          ? contents.asArray().map((ref) => page.doc.context.lookup(ref))
          : [contents]
      let size = 0
      for (const stream of streams) {
        if (stream instanceof PDFRawStream) size += decodePDFRawStream(stream).decode().length
      }
      return { images, size }
    }
    const full = await pageOps(signed)
    expect(full.images).toBeGreaterThan((await pageOps(await without('f-2'))).images)
    expect(full.size).toBeGreaterThan((await pageOps(await without('f-5'))).size)
  })

  it('refuses a source that is not the one the envelope was sent with', async () => {
    const source = await sourcePdf()
    const r = records(source)
    const other = await sourcePdf()
    const changed = Uint8Array.from(other)
    changed[changed.length - 2] = 0x20
    await expect(
      renderSignedPdf(
        { source: changed, envelope: r.envelope, signers: r.signers, fields: [] },
        seal,
      ),
    ).rejects.toBeInstanceOf(SourceDocumentChangedError)
  })

  it('fails loudly when a drawn signature image was not handed in', async () => {
    const source = await sourcePdf()
    const r = records(source)
    await expect(
      renderSignedPdf({ source, envelope: r.envelope, signers: r.signers, fields: r.fields }, seal),
    ).rejects.toThrow(/sig-maya/)
  })
})

describe('readPdfPages', () => {
  it('gives each page’s size as a reader shows it: cropped, and turned with its rotation', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([600, 800])
    doc.addPage([600, 800]).setRotation(degrees(90))
    doc.addPage([600, 800]).setRotation(degrees(270))
    doc.addPage([600, 800]).setCropBox(50, 100, 400, 600)
    doc.addPage([600, 800]).setMediaBox(100, 200, 600, 800)
    const turnedAndCropped = doc.addPage([600, 800])
    turnedAndCropped.setMediaBox(100, 200, 600, 800)
    turnedAndCropped.setCropBox(150, 300, 400, 600)
    turnedAndCropped.setRotation(degrees(90))
    expect(await readPdfPages(await doc.save())).toEqual([
      { width: 600, height: 800 },
      { width: 800, height: 600 },
      { width: 800, height: 600 },
      { width: 400, height: 600 },
      { width: 600, height: 800 },
      { width: 600, height: 400 },
    ])
  })
})

describe('findAnswerTooLong', () => {
  const field = { page: 2, x: 0.69, y: 0.32, width: 0.19, height: 0.06 }
  const pages = [
    { width: 612, height: 792 },
    { width: 612, height: 792 },
  ]

  it('passes answers that fit their box', async () => {
    expect(await findAnswerTooLong([{ field, value: 'Fits easily' }], pages)).toBeNull()
  })

  it('names the page and how many characters fit for an answer that would be unreadably small', async () => {
    const tooLong = await findAnswerTooLong([{ field, value: 'word '.repeat(400) }], pages)
    expect(tooLong).toMatchObject({ page: 2 })
    expect(tooLong?.maxCharacters).toBeGreaterThan(10)
    expect(tooLong?.maxCharacters).toBeLessThan(2000)
  })
})

describe('R6 scripts', () => {
  it('replaces CJK text with U+FFFD instead of dropping it or failing', async () => {
    const source = await sourcePdf()
    const r = records(source)
    const fields = r.fields.map((f) => (f.id === 'f-4' ? { ...f, value: 'Tokyo 東京' } : f))
    const signed = await renderSignedPdf(
      {
        source,
        envelope: r.envelope,
        signers: r.signers,
        fields,
        images: new Map([['sig-maya', PNG]]),
      },
      seal,
    )
    const text = await textOf(signed)
    expect(text).toContain('Tokyo \uFFFD\uFFFD')
  })
})

describe('white-label', () => {
  it('writes the product name into the seal and the certificate', async () => {
    const source = await sourcePdf()
    const r = records(source)
    const acme = makeSealer(identity, { name: 'Acme', productName: 'AcmeDocs' })
    const cert = await renderCertificate({ ...r, productName: 'AcmeDocs' }, acme)
    expect(checkSeal(cert).appName).toBe('AcmeDocs')
    expect(Buffer.from(cert).toString('latin1')).toContain('AcmeDocs')
  })
})

describe('R4 renderCertificate', () => {
  it('lists signers, events and fingerprints, sealed; the recipient copy hides IPs and browsers', async () => {
    const source = await sourcePdf()
    const r = records(source)
    const full = await renderCertificate({ ...r, signedPdfSha256: 'ab'.repeat(32) }, seal)
    const forRecipients = await renderCertificate(
      { ...r, signedPdfSha256: 'ab'.repeat(32), forRecipients: true },
      seal,
    )
    expect(checkSeal(full).ok).toBe(true)
    expect(checkSeal(forRecipients).ok).toBe(true)

    const fullText = await textOf(full)
    expect(fullText).toContain('Certificate of Completion')
    expect(fullText).not.toContain('SignuDoc')
    expect(fullText).toContain('Zoë Ångström')
    expect(fullText).toContain('Maya Ortiz')
    expect(fullText).toContain('203.0.113.7')
    expect(fullText.replace(/\s/g, '')).toContain(r.envelope.sourcePdfHash)

    const recipientText = await textOf(forRecipients)
    expect(recipientText).toContain('Zoë Ångström')
    expect(recipientText).not.toContain('203.0.113.7')
    expect(recipientText).not.toContain('Macintosh')
  })

  it('refuses an envelope that is still out for signature', async () => {
    const source = await sourcePdf()
    const r = records(source)
    await expect(
      renderCertificate({ ...r, envelope: { ...r.envelope, status: 'sent' } }, seal),
    ).rejects.toThrow(/terminal/)
  })
})

describe('R5 audit chain', () => {
  const event = (id: string, event: string, createdAt: number) => ({
    actorEmail: 'zoe@example.com',
    actorType: 'signer',
    createdAt,
    envelopeId: 'env-1',
    event,
    id,
    ipAddress: null,
    metadata: null,
    userAgent: null,
  })
  const chain = chainAuditEvents(
    chainAuditEvents([], [event('a', 'sent', 1), event('b', 'viewed', 2)]),
    [event('c', 'signed', 3)],
  )

  it('numbers and links events, and an untouched chain checks out', () => {
    expect(chain.map((e) => e.sequence)).toEqual([1, 2, 3])
    expect(chain[0]?.prevHash).toBeNull()
    expect(chain[1]?.prevHash).toBe(chain[0]?.rowHash)
    expect(verifyAuditChain(chain)).toEqual({ ok: true, chainedEvents: 3 })
  })

  it('catches an edited, removed or reordered event', () => {
    const [first, second, third] = chain as [ChainedEvent, ChainedEvent, ChainedEvent]
    const edited = chain.map((e, i) => (i === 1 ? { ...e, event: 'signed' } : e))
    expect(verifyAuditChain(edited)).toMatchObject({ ok: false, brokenAtSequence: 2 })
    expect(verifyAuditChain([first, third])).toMatchObject({
      ok: false,
      brokenAtSequence: 2,
    })
    expect(verifyAuditChain([second, first, third])).toMatchObject({
      ok: false,
      brokenAtSequence: 1,
    })
  })
})
