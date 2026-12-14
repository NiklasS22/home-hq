/**
 * MOCK DATA, to be integrated.
 * Placeholder rooms, scenes and quick actions for the Control tab until
 * Home Assistant (and Zigbee2MQTT through it) is wired up. Changes only
 * live in the browser and are lost on reload.
 */

export type Light = { id: string; name: string; on: boolean; brightness: number; dimmable: boolean };
export type Switch = { id: string; name: string; kind: 'plug' | 'fan' | 'tv' | 'speaker'; on: boolean; watts?: number };
export type Climate = { current: number; target: number; humidity: number; mode: 'heat' | 'off' | 'auto' };
export type Cover = { id: string; name: string; position: number }; // 0 closed, 100 open

export type Room = {
  id: string;
  name: string;
  lights: Light[];
  switches: Switch[];
  climate?: Climate;
  covers: Cover[];
};

export type Scene = { id: string; name: string; icon: 'sun' | 'moon' | 'film' | 'coffee' | 'sofa' | 'door'; desc: string };
export type QuickAction = { id: string; name: string; icon: 'power' | 'lock' | 'plane' | 'flame'; desc: string; tone?: 'warn' | 'bad' };

export const rooms: Room[] = [
  {
    id: 'living', name: 'Living room',
    lights: [
      { id: 'l1', name: 'Ceiling', on: true, brightness: 70, dimmable: true },
      { id: 'l2', name: 'Floor lamp', on: true, brightness: 40, dimmable: true },
      { id: 'l3', name: 'TV backlight', on: false, brightness: 100, dimmable: false },
    ],
    switches: [
      { id: 'p1', name: 'TV', kind: 'tv', on: true, watts: 84 },
      { id: 'p2', name: 'Speaker', kind: 'speaker', on: false },
    ],
    climate: { current: 21.4, target: 22, humidity: 44, mode: 'heat' },
    covers: [{ id: 'c1', name: 'Blinds', position: 60 }],
  },
  {
    id: 'kitchen', name: 'Kitchen',
    lights: [
      { id: 'l4', name: 'Counter strip', on: false, brightness: 100, dimmable: true },
      { id: 'l5', name: 'Pendant', on: true, brightness: 85, dimmable: true },
    ],
    switches: [{ id: 'p3', name: 'Coffee machine', kind: 'plug', on: false, watts: 0 }],
    covers: [],
  },
  {
    id: 'bedroom', name: 'Bedroom',
    lights: [{ id: 'l6', name: 'Bedside lamp', on: true, brightness: 25, dimmable: true }],
    switches: [{ id: 'p4', name: 'Fan', kind: 'fan', on: false }],
    climate: { current: 19.1, target: 19, humidity: 51, mode: 'auto' },
    covers: [{ id: 'c2', name: 'Curtains', position: 0 }],
  },
  {
    id: 'office', name: 'Office',
    lights: [{ id: 'l7', name: 'Desk lamp', on: true, brightness: 90, dimmable: true }],
    switches: [{ id: 'p5', name: 'Monitor plug', kind: 'plug', on: true, watts: 37 }],
    climate: { current: 20.6, target: 21, humidity: 42, mode: 'heat' },
    covers: [],
  },
  {
    id: 'hallway', name: 'Hallway',
    lights: [{ id: 'l8', name: 'Hallway strip', on: false, brightness: 60, dimmable: true }],
    switches: [],
    covers: [],
  },
  {
    id: 'bathroom', name: 'Bathroom',
    lights: [{ id: 'l9', name: 'Mirror light', on: false, brightness: 100, dimmable: false }],
    switches: [],
    climate: { current: 22.8, target: 23, humidity: 63, mode: 'off' },
    covers: [],
  },
];

export const scenes: Scene[] = [
  { id: 'morning', name: 'Good morning', icon: 'coffee', desc: 'Kitchen lights, blinds open, coffee on' },
  { id: 'day', name: 'Bright', icon: 'sun', desc: 'All lights 100 %' },
  { id: 'relax', name: 'Relax', icon: 'sofa', desc: 'Living room dimmed warm' },
  { id: 'movie', name: 'Movie', icon: 'film', desc: 'TV backlight only, blinds closed' },
  { id: 'night', name: 'Good night', icon: 'moon', desc: 'All off, bedroom 10 %' },
  { id: 'leave', name: 'Leaving', icon: 'door', desc: 'All off, heating eco' },
];

export const quickActions: QuickAction[] = [
  { id: 'lights-off', name: 'All lights off', icon: 'power', desc: 'Every light in the home' },
  { id: 'lock', name: 'Lock front door', icon: 'lock', desc: 'Front door lock' },
  { id: 'away', name: 'Away mode', icon: 'plane', desc: 'Heating eco, cameras armed', tone: 'warn' },
  { id: 'boost', name: 'Heating boost', icon: 'flame', desc: '+2 °C for 30 min' },
];
