import { useRef, useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { ImageIcon, Upload, X, Loader2, Camera, SwitchCamera } from "lucide-react";
import { toast } from "sonner";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";

interface ImageUploaderProps {
  value?: string | null;
  onChange: (url: string) => void;
  onClear?: () => void;
  label?: string;
  className?: string;
}

export function ImageUploader({ value, onChange, onClear, label = "Product Image", className = "" }: ImageUploaderProps) {
  const fileRef  = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver]   = useState(false);

  /* ── Live camera (PC webcam + phone camera via getUserMedia) ───────── */
  const videoRef   = useRef<HTMLVideoElement | null>(null);
  const streamRef  = useRef<MediaStream | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [facing, setFacing]         = useState<"environment" | "user">("environment");
  const [camStarting, setCamStarting] = useState(false);
  const [camError, setCamError]       = useState<string | null>(null);
  // getUserMedia only exists in a secure context (https or localhost).
  const cameraSupported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  const upload = async (file: File) => {
    if (!file.type.startsWith("image/")) { toast.error("Only image files allowed"); return; }
    if (file.size > 8 * 1024 * 1024) { toast.error("Image must be under 8 MB"); return; }

    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`${BASE_URL}/api/upload/product-image`, { method: "POST", body: fd });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error ?? "Upload failed");
      onChange(data.url);
      toast.success("Image uploaded");
    } catch (e: any) {
      toast.error(e.message ?? "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const handleFile = (f: File | null | undefined) => { if (f) upload(f); };

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startCamera = useCallback(async (mode: "environment" | "user") => {
    if (!cameraSupported) { setCamError("This device/browser has no camera access."); return; }
    setCamError(null);
    setCamStarting(true);
    try {
      stopCamera();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      const v = videoRef.current;
      if (v) { v.srcObject = stream; try { await v.play(); } catch { /* autoplay quirk — still renders */ } }
    } catch (e: any) {
      setCamError(
        e?.name === "NotAllowedError" ? "Camera blocked. Allow camera access in your browser and try again."
        : e?.name === "NotFoundError" ? "No camera found on this device."
        : (e?.message ?? "Could not open the camera."),
      );
    } finally {
      setCamStarting(false);
    }
  }, [cameraSupported, stopCamera]);

  // Start/stop the stream as the modal opens/closes or the camera is switched.
  useEffect(() => {
    if (!cameraOpen) return;
    startCamera(facing);
    return () => stopCamera();
  }, [cameraOpen, facing, startCamera, stopCamera]);

  // Safety: release the camera if the component unmounts while open.
  useEffect(() => () => stopCamera(), [stopCamera]);

  const openCamera  = () => { setCamError(null); setCameraOpen(true); };
  const closeCamera = () => { setCameraOpen(false); stopCamera(); };

  const capturePhoto = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) { toast.error("Camera is still starting…"); return; }
    const canvas = document.createElement("canvas");
    canvas.width  = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) { toast.error("Capture failed"); return; }
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) { toast.error("Capture failed"); return; }
      closeCamera();
      upload(new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }));
    }, "image/jpeg", 0.9);
  };

  return (
    <div className={className}>
      <p className="text-sm font-bold text-muted-foreground mb-1.5 flex items-center gap-1.5">
        <ImageIcon className="w-3.5 h-3.5" />
        {label}
        <span className="text-xs font-normal normal-case">(optional)</span>
      </p>

      {value ? (
        /* Preview + replace (file) / retake (camera) / clear */
        <div className="relative inline-block group">
          <img
            src={value}
            alt="Product"
            className="w-32 h-32 rounded-2xl object-cover border-2 border-border shadow-sm"
            onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
          />
          <div className="absolute inset-0 bg-black/50 rounded-2xl opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
            {cameraSupported && (
              <button
                type="button"
                onClick={openCamera}
                className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/40 flex items-center justify-center text-white transition-all"
                title="Take photo"
              >
                <Camera className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/40 flex items-center justify-center text-white transition-all"
              title="Upload file"
            >
              <Upload className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => { onChange(""); onClear?.(); }}
              className="w-8 h-8 rounded-full bg-red-500/80 hover:bg-red-500 flex items-center justify-center text-white transition-all"
              title="Remove image"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {/* Drop zone / file upload */}
          <div
            className={`relative border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all ${
              dragOver
                ? "border-primary bg-primary/5 scale-[1.01]"
                : "border-muted-foreground/30 hover:border-primary/50 hover:bg-primary/5"
            } ${uploading ? "pointer-events-none opacity-60" : ""}`}
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              handleFile(e.dataTransfer.files[0]);
            }}
          >
            {uploading ? (
              <div className="flex flex-col items-center gap-2">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
                <p className="text-sm font-bold text-primary">Uploading…</p>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <div className="w-12 h-12 rounded-xl bg-muted flex items-center justify-center">
                  <Upload className="w-5 h-5 text-muted-foreground" />
                </div>
                <p className="text-sm font-bold text-foreground">Tap to upload or drag & drop</p>
                <p className="text-xs text-muted-foreground">PNG, JPG, WEBP · max 8 MB</p>
              </div>
            )}
          </div>

          {/* Take-photo button (PC webcam or phone camera) */}
          {cameraSupported && !uploading && (
            <button
              type="button"
              onClick={openCamera}
              className="w-full h-11 rounded-2xl border-2 border-primary/40 bg-primary/5 hover:bg-primary/10 text-primary font-bold text-sm flex items-center justify-center gap-2 transition-all active:scale-[0.99]"
            >
              <Camera className="w-4 h-4" /> Take photo with camera
            </button>
          )}
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => { handleFile(e.target.files?.[0]); e.currentTarget.value = ""; }}
      />

      {/* ── Live camera modal ───────────────────────────────────────── */}
      {cameraOpen && createPortal(
        <div className="fixed inset-0 z-[120] bg-black/95 flex flex-col items-center justify-center p-4" role="dialog" aria-label="Camera">
          <div className="relative w-full max-w-sm aspect-[3/4] rounded-2xl overflow-hidden bg-black border border-white/10">
            {/* mirror the front camera so it feels natural */}
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`w-full h-full object-cover ${facing === "user" ? "-scale-x-100" : ""}`}
            />
            {camStarting && (
              <div className="absolute inset-0 flex items-center justify-center">
                <Loader2 className="w-8 h-8 animate-spin text-white" />
              </div>
            )}
            {camError && (
              <div className="absolute inset-0 flex items-center justify-center p-5 text-center">
                <p className="text-white/90 text-sm font-medium">{camError}</p>
              </div>
            )}
          </div>

          <div className="flex items-center justify-center gap-8 mt-7">
            <button
              type="button"
              onClick={closeCamera}
              className="px-4 py-2 rounded-xl text-white/80 hover:text-white text-sm font-bold"
            >
              Cancel
            </button>

            {/* Shutter */}
            <button
              type="button"
              onClick={capturePhoto}
              disabled={!!camError || camStarting}
              aria-label="Capture photo"
              className="w-16 h-16 rounded-full bg-white ring-4 ring-white/30 hover:ring-white/50 active:scale-95 transition-all disabled:opacity-40 flex items-center justify-center"
            >
              <span className="w-12 h-12 rounded-full border-2 border-black/20" />
            </button>

            <button
              type="button"
              onClick={() => setFacing((f) => (f === "environment" ? "user" : "environment"))}
              disabled={camStarting}
              aria-label="Switch camera"
              className="p-3 rounded-xl text-white/80 hover:text-white disabled:opacity-40"
              title="Switch camera"
            >
              <SwitchCamera className="w-6 h-6" />
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
