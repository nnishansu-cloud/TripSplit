const storedReceipt = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/;
export function validReceipt(data: string) {
  if (data.length > 340_000) return false;
  const match = storedReceipt.exec(data);
  if (!match || match[2].length < 20 || match[2].length % 4 !== 0) return false;
  const signature = atob(match[2].slice(0, 16));
  if (match[1] === 'png') return signature.startsWith('\x89PNG\r\n\x1a\n');
  if (match[1] === 'jpeg') return signature.startsWith('\xff\xd8\xff');
  return signature.startsWith('RIFF') && signature.slice(8, 12) === 'WEBP';
}
