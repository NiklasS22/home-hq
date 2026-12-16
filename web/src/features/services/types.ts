export type Service = { name: string; url: string; description?: string; icon?: string; health?: { status: 'up' | 'down'; code?: number; ms: number } };
export type ServicesData = { _note?: string; groups: { name: string; items: Service[] }[] };
