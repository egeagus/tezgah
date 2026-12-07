// Build-time settings. VITE_TEZGAH_MERCHANT is the default merchant G-address baked into a build
// (the demo build sets it); without it the app opens on Settings until a merchant is saved.
interface ImportMetaEnv {
  readonly VITE_TEZGAH_MERCHANT?: string;
}
