import type { CameraSpec } from '../core/schema';

export function normalizeCamera(camera: CameraSpec | undefined): CameraSpec | undefined {
  if (!camera) return undefined;
  const { shotSize, angle, lens, dof, focusElementId, horizon } = camera;
  const next: CameraSpec = {
    ...(shotSize && shotSize !== 'auto' && { shotSize }),
    ...(angle && angle !== 'auto' && { angle }),
    ...(lens && lens !== 'auto' && { lens }),
    ...(dof && dof !== 'auto' && { dof }),
    ...(focusElementId && { focusElementId }),
    ...(horizon && (horizon.enabled || horizon.y !== 0.5 || horizon.rollDeg || horizon.vanishingPointX !== undefined) && { horizon }),
  };
  return Object.keys(next).length ? next : undefined;
}

export function setHorizonEnabled(camera: CameraSpec | undefined, enabled: boolean): CameraSpec | undefined {
  return normalizeCamera({ ...camera, horizon: { y: 0.5, ...camera?.horizon, enabled } });
}
