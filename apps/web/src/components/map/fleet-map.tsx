import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';

export interface MapPin {
  id: string;
  latitude: number;
  longitude: number;
  /** Texto accesible del marcador (también tooltip). */
  label: string;
  tone: 'ok' | 'info' | 'danger';
}

/**
 * Mapa de inicios de ruta con Leaflet (BSD-2-Clause) directamente, sin react-leaflet
 * (licencia Hippocratic, no OSI). Los marcadores son enfocables con Tab (opción keyboard de
 * Leaflet) y tienen texto alternativo. El mapa es decorativo respecto de la tabla equivalente
 * que siempre acompaña a este componente.
 *
 * Teselas: OpenStreetMap (atribución obligatoria, ODbL). Para producción con tráfico real,
 * configurar VITE_MAP_TILES_URL con un proveedor propio o comercial (la política de uso de
 * tile.openstreetmap.org no admite uso intensivo).
 */
const TILES = import.meta.env.VITE_MAP_TILES_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const COLORS = { ok: '#1b6b3a', info: '#1d4f91', danger: '#b42318' };

export default function FleetMap({ pins, label }: { pins: MapPin[]; label: string }) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!container.current || map.current) return;
    map.current = L.map(container.current, { scrollWheelZoom: false, keyboard: true, zoomControl: true }).setView([-33.45, -70.66], 9);
    L.tileLayer(TILES, {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    container.current.setAttribute('aria-label', label);
    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, [label]);

  useEffect(() => {
    if (!map.current || !layer.current) return;
    layer.current.clearLayers();
    const bounds: L.LatLngExpression[] = [];
    for (const pin of pins) {
      const icon = L.divIcon({
        className: '',
        html: `<span style="display:block;width:22px;height:22px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${COLORS[pin.tone]};border:3px solid #fff;box-shadow:0 1px 4px rgb(0 0 0/.4)"></span>`,
        iconSize: [22, 22],
        iconAnchor: [11, 22],
      });
      L.marker([pin.latitude, pin.longitude], { icon, title: pin.label, alt: pin.label, keyboard: true })
        .bindTooltip(pin.label)
        .addTo(layer.current);
      bounds.push([pin.latitude, pin.longitude]);
    }
    if (bounds.length) map.current.fitBounds(L.latLngBounds(bounds), { padding: [40, 40], maxZoom: 13 });
  }, [pins]);

  return <div ref={container} role="region" className="h-80 w-full rounded-md border border-line md:h-96" />;
}
