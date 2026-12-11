import QRCode from 'qrcode';

// Draws the payment request as a QR (error correction M, the standard 4-module quiet zone) up to
// 360 CSS px wide on a phone and 480 on a tablet, the size of its tile in style.css, then records the
// exact string it encodes in canvas.dataset.uri, so the evidence script and the end-to-end test read
// what the QR carries. Called again on resize.
export async function drawQr(canvas: HTMLCanvasElement, uri: string): Promise<void> {
  const viewport = document.documentElement.clientWidth;
  const width = Math.min(viewport >= 768 ? 480 : 360, viewport - 32);
  await QRCode.toCanvas(canvas, uri, { errorCorrectionLevel: 'M', margin: 4, width });
  canvas.dataset.uri = uri;
}
