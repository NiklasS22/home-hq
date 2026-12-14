import { SlidersHorizontal } from 'lucide-react';

export function ControlTab() {
  return (
    <div className="placeholder">
      <SlidersHorizontal size={40} strokeWidth={1.5} style={{ justifySelf: 'center', opacity: 0.5 }} aria-hidden />
      <h2>To be developed</h2>
      <p className="muted">Room, light and climate controls will live here.</p>
    </div>
  );
}
