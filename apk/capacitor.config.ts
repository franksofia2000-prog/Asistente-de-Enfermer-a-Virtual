import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "cu.enfermeria.asistenteia",
  appName: "Asistente IA Enfermería Cuba",
  webDir: "web/www",
  // La app es 100% offline: nada de server.url ni de cleartext a internet.
  android: {
    allowMixedContent: false,
  },
  plugins: {
    // El plugin nativo AiEngine (micrófono -> Whisper -> Qwen) se registra
    // en MainActivity; aquí solo se documenta su nombre.
  },
};

export default config;
