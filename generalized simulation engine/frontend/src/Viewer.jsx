import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

const TRAIL_SECONDS = 3;

function bounds(frames) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const path of Object.values(frames.positions)) {
    for (const p of path) {
      for (let k = 0; k < 3; k++) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
    }
  }
  return { min, max };
}

function springPoints(a, b, coils = 12, radius) {
  const A = new THREE.Vector3(...a);
  const B = new THREE.Vector3(...b);
  const d = new THREE.Vector3().subVectors(B, A);
  const len = d.length();
  const u = len > 1e-9 ? d.clone().divideScalar(len) : new THREE.Vector3(0, 1, 0);
  const ref = Math.abs(u.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const n1 = new THREE.Vector3().crossVectors(u, ref).normalize();
  const n2 = new THREE.Vector3().crossVectors(u, n1).normalize();
  const pts = [A.clone(), A.clone().addScaledVector(d, 0.08)];
  const steps = coils * 16;
  for (let i = 0; i <= steps; i++) {
    const s = i / steps;
    const ang = s * coils * 2 * Math.PI;
    pts.push(A.clone().addScaledVector(d, 0.08 + 0.84 * s)
      .addScaledVector(n1, radius * Math.cos(ang)).addScaledVector(n2, radius * Math.sin(ang)));
  }
  pts.push(A.clone().addScaledVector(d, 0.92), B.clone());
  return pts;
}

function setRod(mesh, a, b) {
  const A = new THREE.Vector3(...a);
  const B = new THREE.Vector3(...b);
  const d = new THREE.Vector3().subVectors(B, A);
  const len = Math.max(d.length(), 1e-6);
  mesh.position.copy(A).addScaledVector(d, 0.5);
  mesh.scale.set(1, len, 1);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
}

/** three.js view of a precomputed trajectory. `frameRef.current` is the frame index to draw. */
export default function Viewer({ info, frames, frameRef, trails }) {
  const mountRef = useRef(null);

  useEffect(() => {
    if (!info || !frames) return undefined;
    const mount = mountRef.current;
    const width = mount.clientWidth;
    const height = mount.clientHeight;
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(width, height);
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(dark ? 0x14161a : 0xf6f7f9);
    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(3, 5, 6);
    scene.add(sun);

    const { min, max } = bounds(frames);
    const center = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 0.5);
    const camera = new THREE.PerspectiveCamera(35, width / height, span / 100, span * 100);
    const dist = (span * 0.75) / Math.tan((35 * Math.PI) / 360) / Math.min(1, width / height);
    if (info.ndim === 3) {
      camera.position.set(center.x + dist * 0.55, center.y + dist * 0.45, center.z + dist * 0.75);
    } else {
      camera.position.set(center.x, center.y, center.z + dist);
    }
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    controls.update();

    // Reference grid in the plane of motion
    const grid = new THREE.GridHelper(span * 3, 30, dark ? 0x3a3f48 : 0xc9ced6, dark ? 0x262a31 : 0xe2e5ea);
    if (info.ndim === 2) {
      grid.rotation.x = Math.PI / 2;
      grid.position.set(center.x, center.y, -span * 0.02);
    } else {
      grid.position.set(center.x, min[1] - span * 0.05, center.z);
    }
    scene.add(grid);

    const styles = info.render.bodies || {};
    const kinds = Object.fromEntries(info.points.map((p) => [p.name, p.kind]));
    const linked = new Set((info.render.links || []).flatMap((l) => [l.a, l.b]));
    const objects = [];

    for (const p of info.points) {
      const isBody = p.kind === "body" || p.kind === "rigid";
      if (!isBody && !linked.has(p.name)) continue;
      const st = styles[p.name] || { radius: isBody ? span / 30 : span / 80, color: "#4f8cff", shape: "sphere" };
      const r = isBody ? st.radius : span / 90;
      let geom;
      if (!isBody) geom = new THREE.BoxGeometry(r * 2, r * 2, r * 2);
      else if (st.shape === "box") geom = new THREE.BoxGeometry(r * 2.4, r * 1.4, r * 1.4);
      else geom = new THREE.SphereGeometry(r, 32, 16);
      const mat = new THREE.MeshStandardMaterial({
        color: isBody ? st.color : (dark ? 0x9aa3ad : 0x5c6570), roughness: 0.45, metalness: 0.1,
      });
      const mesh = new THREE.Mesh(geom, mat);
      scene.add(mesh);
      const angleName = p.kind === "rigid" ? p.name : null;
      objects.push({ name: p.name, mesh, angleName });

      if (isBody && st.trail && trails) {
        const n = Math.max(2, Math.round(TRAIL_SECONDS * (frames.t.length / frames.t[frames.t.length - 1])));
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: st.color, transparent: true, opacity: 0.7 }));
        line.frustumCulled = false;
        scene.add(line);
        objects.push({ name: p.name, trail: line, n });
      }
    }

    const rodMat = new THREE.MeshStandardMaterial({ color: dark ? 0xcfd5dc : 0x39404a, roughness: 0.6 });
    const links = (info.render.links || []).map((l) => {
      if (l.kind === "rod") {
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(span / 220, span / 220, 1, 12), rodMat);
        scene.add(mesh);
        return { ...l, mesh };
      }
      const geo = new THREE.BufferGeometry();
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({
        color: l.kind === "spring" ? (dark ? 0xf2b134 : 0xb7791f) : (dark ? 0xaab2bd : 0x6b7280),
      }));
      line.frustumCulled = false;
      scene.add(line);
      return { ...l, line };
    });

    const nframes = frames.t.length;
    let raf = 0;
    const draw = () => {
      const i = Math.min(Math.max(frameRef.current | 0, 0), nframes - 1);
      for (const o of objects) {
        const path = frames.positions[o.name];
        if (o.mesh) {
          o.mesh.position.set(...path[i]);
          if (o.angleName && frames.angles[o.angleName]) o.mesh.rotation.z = frames.angles[o.angleName][i];
        } else if (o.trail) {
          const attr = o.trail.geometry.getAttribute("position");
          const start = Math.max(0, i - o.n + 1);
          for (let k = 0; k < o.n; k++) {
            const p = path[Math.min(start + k, i)];
            attr.setXYZ(k, p[0], p[1], p[2]);
          }
          attr.needsUpdate = true;
        }
      }
      for (const l of links) {
        const a = frames.positions[l.a][i];
        const b = frames.positions[l.b][i];
        if (l.mesh) setRod(l.mesh, a, b);
        else if (l.kind === "spring") l.line.geometry.setFromPoints(springPoints(a, b, 12, span / 60));
        else l.line.geometry.setFromPoints([new THREE.Vector3(...a), new THREE.Vector3(...b)]);
      }
      renderer.render(scene, camera);
      raf = requestAnimationFrame(draw);
    };
    draw();

    const onResize = () => {
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(mount);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      mount.removeChild(renderer.domElement);
    };
  }, [info, frames, frameRef, trails]);

  return <div className="viewer" ref={mountRef} />;
}
