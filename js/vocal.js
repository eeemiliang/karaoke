// 去人聲引擎（實驗功能）
// 原理：瀏覽器不讓網頁讀 YouTube 影片的聲音，但可以「分享分頁」拿到電視分頁播出的聲音。
// 拿到後用「中央聲道相消」：大部分歌曲的人聲錄在左右聲道正中間，左聲道減右聲道就能把人聲消掉。
// 原本電視分頁的聲音會被靜音（suppressLocalAudioPlayback），改由這個視窗播出處理後的聲音。

const $ = (id) => document.getElementById(id);
const bc = new BroadcastChannel("karaoke-vocal");

let settings = { on: true, guide: 0 };
let ctx = null, nodes = null, stream = null;

function setStatus(text, cls = "") {
  $("status").textContent = text;
  $("status").className = `status ${cls}`;
}

function applySettings() {
  if (!nodes) return;
  const t = ctx.currentTime;
  const on = settings.on !== false;
  const g = Math.max(0, Math.min(1, Number(settings.guide) || 0));
  nodes.wet.gain.setTargetAtTime(on ? 1 : 0, t, 0.05);
  nodes.dry.gain.setTargetAtTime(on ? 0 : 1, t, 0.05);
  nodes.guide.gain.setTargetAtTime(g, t, 0.05);
  setStatus(on ? `去人聲：開（導唱 ${Math.round(g * 100)}%）` : "去人聲：關（原聲播放中）", "ok");
}

function buildGraph(s) {
  ctx = new AudioContext({ latencyHint: "interactive" });
  const src = ctx.createMediaStreamSource(s);
  const split = ctx.createChannelSplitter(2);
  src.connect(split);

  // 中間（L+R）與兩側（L−R）
  const mid = ctx.createGain();
  const side = ctx.createGain();
  const lMid = ctx.createGain(); lMid.gain.value = 0.5;
  const rMid = ctx.createGain(); rMid.gain.value = 0.5;
  const lSide = ctx.createGain(); lSide.gain.value = 0.5;
  const rSide = ctx.createGain(); rSide.gain.value = -0.5;
  split.connect(lMid, 0); split.connect(rMid, 1);
  split.connect(lSide, 0); split.connect(rSide, 1);
  lMid.connect(mid); rMid.connect(mid);
  lSide.connect(side); rSide.connect(side);

  // 低音（貝斯、大鼓）通常也在中間，消人聲時會一起被消掉，所以把 150Hz 以下補回來
  const lp1 = ctx.createBiquadFilter(); lp1.type = "lowpass"; lp1.frequency.value = 150;
  const lp2 = ctx.createBiquadFilter(); lp2.type = "lowpass"; lp2.frequency.value = 150;
  mid.connect(lp1); lp1.connect(lp2);

  // 導唱：把一點原本的中間聲道（含人聲）加回來
  const guide = ctx.createGain(); guide.gain.value = 0;
  mid.connect(guide);

  // 去人聲後的聲音（單聲道，送到左右兩邊）
  const wet = ctx.createGain(); wet.gain.value = 1;
  wet.channelCount = 1; wet.channelCountMode = "explicit";
  side.connect(wet); lp2.connect(wet); guide.connect(wet);

  // 關掉去人聲時播原聲
  const dry = ctx.createGain(); dry.gain.value = 0;
  src.connect(dry);

  const out = ctx.createGain();
  wet.connect(out); dry.connect(out);
  out.connect(ctx.destination);

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  out.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    let peak = 0;
    for (const v of buf) peak = Math.max(peak, Math.abs(v));
    $("meter").style.width = `${Math.min(100, peak * 140)}%`;
  }, 100);

  // 給電視「自動對齊第一句」用：中間、兩側在人聲頻段（300–3400Hz）的音量
  const band = (input) => {
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 300;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3400;
    const an = ctx.createAnalyser(); an.fftSize = 1024;
    input.connect(hp); hp.connect(lp); lp.connect(an);
    return an;
  };
  const midAn = band(mid), sideAn = band(side);
  const fbuf = new Float32Array(1024);
  const db = (an) => {
    an.getFloatTimeDomainData(fbuf);
    let sum = 0;
    for (const v of fbuf) sum += v * v;
    return Math.max(-100, 10 * Math.log10(sum / fbuf.length + 1e-12));
  };
  setInterval(() => { if (nodes) bc.postMessage({ type: "feat", mid: db(midAn), side: db(sideAn) }); }, 50);

  nodes = { wet, dry, guide };
  applySettings();
}

async function start() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    setStatus("這個瀏覽器不支援，請用電腦版 Chrome 或 Edge。", "err");
    return;
  }
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: "browser", frameRate: 1, width: 320 },
      audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
      preferCurrentTab: false,
      selfBrowserSurface: "exclude",
      surfaceSwitching: "include",
      systemAudio: "exclude",
    });
  } catch {
    setStatus("沒有分享成功，請再按一次「開始」。", "err");
    return;
  }
  const audio = stream.getAudioTracks()[0];
  if (!audio) {
    stream.getTracks().forEach((t) => t.stop());
    setStatus("沒有拿到聲音：請選「分頁」，並打開「同時分享分頁音訊」。", "err");
    return;
  }
  audio.addEventListener("ended", stop);
  $("go").hidden = true;
  buildGraph(stream);
  if (audio.getSettings().channelCount === 1) setStatus("注意：抓到的是單聲道，去人聲會沒有效果。", "err");
  post();
}

function stop() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  ctx?.close();
  ctx = null; nodes = null;
  $("go").hidden = false;
  $("meter").style.width = "0";
  setStatus("已停止。電視分頁的聲音會恢復正常。");
  post();
}

function post() { bc.postMessage({ type: "status", running: !!nodes }); }

bc.onmessage = (e) => {
  if (e.data?.type === "settings") { settings = { ...settings, ...e.data.settings }; applySettings(); }
};
bc.postMessage({ type: "hello" });
setInterval(post, 2000);
window.addEventListener("pagehide", () => bc.postMessage({ type: "status", running: false }));

$("go").addEventListener("click", start);
