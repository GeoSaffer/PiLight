PiLight's Windows and Linux packages carry Microsoft's ONNX Runtime (MIT) in this folder. It runs the model that finds a photo's
subject (src-tauri/src/finder.rs) and the one that finds its depth (src-tauri/src/depth.rs). `npm run engine` fetches it for the computer you're on, and `tauri build` runs that by itself.
Without it PiLight works too, only without those.
