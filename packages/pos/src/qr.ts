import QRCode from 'qrcode';

// Draws the payment request as a QR (error correction M) up to 360 CSS px wide, then records the
// exact string it encodes in canvas.dataset.uri, so the evidence script and the end-to-end test read
// what the QR carries. Called again on resize.
export async function drawQr(canvas: HTMLCanvasElement, uri: string): Promise<void> {
  const width = Math.min(360, document.documentElement.clientWidth - 48);
  await QRCode.toCanvas(canvas, uri, { errorCorrectionLevel: 'M', margin: 2, width });
  canvas.dataset.uri = uri;
}
