const img = document.getElementById('view-img');
const hud = document.getElementById('hud');
const statusEl = document.getElementById('status');
const adapterInfo = document.getElementById('adapter-info');
const timeSlider = document.getElementById('time-slider');
const timeLabel = document.getElementById('time-label');
const playBtn = document.getElementById('play-btn');
const moveLightsCb = document.getElementById('move-lights');
const resSelect = document.getElementById('res-select');

const state = {
	camPos: [8, 5, 9], camTarget: [0, 1.2, 0], fov: 55,
	time: 14, moveLights: false, animTime: 0, playing: false,
	width: 960, height: 540,
};
const presets = {
	exterior: { camPos: [7.5, 4.5, 8.5], camTarget: [0, 1.2, 0] },
	living:   { camPos: [-1.5, 1.7, 3.5], camTarget: [-1.5, 1.1, 0.5] },
	bedroom:  { camPos: [2.5, 1.7, -1.5], camTarget: [2.5, 1.0, -3.0] },
};
function fmtTime(t){ const h=Math.floor(((t%24)+24)%24); const m=Math.floor((t%1)*60); return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`; }

async function fetchInfo() {
	try { const j = await (await fetch('/info')).json(); adapterInfo.textContent = `${j.adapter?.name || ''} (${j.backend})`; } catch {}
}

let controlTimer = null;
function sendControl() {
	const [rw,rh] = resSelect.value.split('x').map(Number);
	state.width = rw; state.height = rh;
	const body = JSON.stringify({
		camPos: state.camPos, camTarget: state.camTarget, fov: state.fov,
		time: state.time, moveLights: state.moveLights, animTime: state.animTime,
		width: state.width, height: state.height,
	});
	fetch('/control', { method:'POST', headers:{'Content-Type':'application/json'}, body }).catch(()=>{});
}
function scheduleControl() {
	if (controlTimer) return;
	controlTimer = setTimeout(() => { controlTimer = null; sendControl(); }, 16);
}

// HUD from /status
let lastSeq = 0, frames = 0, fpsT0 = performance.now(), fps = 0, serverMs = 0;
async function pollStatus() {
	try {
		const j = await (await fetch('/status')).json();
		serverMs = j.ms || 0;
		if (j.seq !== lastSeq) { frames += (j.seq - lastSeq); lastSeq = j.seq; }
		const now = performance.now();
		if (now - fpsT0 > 500) { fps = frames * 1000 / (now - fpsT0); frames = 0; fpsT0 = now; }
		hud.textContent =
`FPS           ${fps.toFixed(1)}
Server render ${serverMs.toFixed(1)} ms
Resolution    ${state.width}x${state.height}
Time          ${fmtTime(state.time)}
Backend       FourJS native Rust+wgpu (Vulkan)`;
		statusEl.textContent = `Stream seq ${lastSeq}, render ${serverMs.toFixed(0)} ms`;
	} catch {}
}
setInterval(pollStatus, 500);

// Orbit
let dragging=false, panning=false, lastX=0, lastY=0;
function getSpherical() {
	const dx=state.camPos[0]-state.camTarget[0], dy=state.camPos[1]-state.camTarget[1], dz=state.camPos[2]-state.camTarget[2];
	const r=Math.hypot(dx,dy,dz)||0.001; return { r, theta:Math.atan2(dx,dz), phi:Math.acos(Math.max(-1,Math.min(1,dy/r))) };
}
function setFromSpherical(r,theta,phi) {
	phi=Math.max(0.1,Math.min(Math.PI-0.1,phi)); r=Math.max(1,Math.min(60,r));
	state.camPos = [state.camTarget[0]+r*Math.sin(phi)*Math.sin(theta), state.camTarget[1]+r*Math.cos(phi), state.camTarget[2]+r*Math.sin(phi)*Math.cos(theta)];
}
img.addEventListener('contextmenu', e=>e.preventDefault());
img.addEventListener('mousedown', e => { dragging=e.button===0; panning=e.button===2; lastX=e.clientX; lastY=e.clientY; });
window.addEventListener('mouseup', () => { dragging=false; panning=false; });
window.addEventListener('mousemove', e => {
	if (!dragging && !panning) return;
	const dx=e.clientX-lastX, dy=e.clientY-lastY; lastX=e.clientX; lastY=e.clientY;
	if (dragging) { const s=getSpherical(); setFromSpherical(s.r, s.theta-dx*0.005, s.phi-dy*0.005); scheduleControl(); }
	else if (panning) {
		const s=getSpherical();
		const fwd=[state.camTarget[0]-state.camPos[0],0,state.camTarget[2]-state.camPos[2]]; const fl=Math.hypot(fwd[0],fwd[2])||1; fwd[0]/=fl; fwd[2]/=fl;
		const right=[fwd[2],0,-fwd[0]]; const sc=s.r*0.002;
		const pan=[right[0]*-dx*sc+fwd[0]*dy*sc, dy*sc, right[2]*-dx*sc+fwd[2]*dy*sc];
		for(let i=0;i<3;i++){state.camPos[i]+=pan[i]; state.camTarget[i]+=pan[i];}
		scheduleControl();
	}
});
img.addEventListener('wheel', e => { e.preventDefault(); const s=getSpherical(); setFromSpherical(s.r*(1+e.deltaY*0.001), s.theta, s.phi); scheduleControl(); }, {passive:false});

for (const btn of document.querySelectorAll('[data-preset]')) btn.addEventListener('click', () => { const p=presets[btn.dataset.preset]; if(p){ state.camPos=p.camPos.slice(); state.camTarget=p.camTarget.slice(); sendControl(); } });
timeSlider.addEventListener('input', () => { state.time=parseFloat(timeSlider.value); timeLabel.textContent=fmtTime(state.time); scheduleControl(); });
playBtn.addEventListener('click', () => { state.playing=!state.playing; playBtn.textContent = state.playing ? '⏸ Pause' : '▶ Play'; if(state.playing) sendControl(); });
moveLightsCb.addEventListener('change', () => { state.moveLights=moveLightsCb.checked; sendControl(); });
resSelect.addEventListener('change', () => sendControl());

let lastT = performance.now();
function tick(now) {
	const dt=(now-lastT)/1000; lastT=now;
	if (state.playing) { state.time=(state.time+dt*0.9)%24; timeSlider.value=state.time; timeLabel.textContent=fmtTime(state.time); scheduleControl(); }
	if (state.moveLights) { state.animTime+=dt; scheduleControl(); }
	requestAnimationFrame(tick);
}

fetchInfo();
// Start stream
img.src = '/stream?' + Date.now();
sendControl();
requestAnimationFrame(tick);
