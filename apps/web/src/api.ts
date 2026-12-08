export async function downloadFrom(url: string, filename: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) throw new Error((await res.text()) || 'Download failed');
  const objectUrl = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

export async function deleteRun(filename: string): Promise<void> {
  const res = await fetch(`/api/results/${filename}`, { method: 'DELETE' });
  if (!res.ok) throw new Error((await res.text()) || 'Failed to delete');
}

export async function errorMessageOf(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const error =
    typeof body === 'object' && body !== null && 'error' in body ? body.error : undefined;
  return typeof error === 'string' && error ? error : response.statusText;
}
