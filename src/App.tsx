import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import {
  Box,
  Camera,
  Download,
  Focus,
  FolderOpen,
  Hand,
  Image as ImageIcon,
  Keyboard,
  Loader2,
  Minus,
  PackageCheck,
  PackageOpen,
  PanelRightClose,
  PanelRightOpen,
  PenTool,
  Plus,
  Printer,
  Redo2,
  RefreshCw,
  Rotate3d,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import SceneViewport, { type SceneViewportHandle, type ViewName, type VideoMode } from './components/SceneViewport';
import PhotoViewport from './components/PhotoViewport';
import ProductPhoto from './components/ProductPhoto';
import ProductPanel from './components/panels/ProductPanel';
import DesignPanel from './components/panels/DesignPanel';
import PhotoPanel from './components/panels/PhotoPanel';
import ScenePanel from './components/panels/ScenePanel';
import ExportPanel, { exportSizeLabel } from './components/panels/ExportPanel';
import LabelCanvas from './components/LabelCanvas';
import LabelPanel, { labelThumbnail } from './components/panels/LabelPanel';
import PrintPanel from './components/panels/PrintPanel';
import ProjectList from './components/panels/ProjectList';
import type { VideoResult } from './components/panels/VideoRecorder';
import {
  canOpen,
  formatDimensions,
  getPreset,
  resolvePreset,
  isFittedBox,
  mixPreset,
  rowFaces,
  type FaceKey,
} from './constants/presets';
import { buildDieline, dielineSvg } from './lib/dieline';
import { frontTurn, labelFace, type LabelDesign } from './lib/label/model';
import { labelPdf, useLabelPictures } from './lib/label/render';
import { DRAFT_ID, saveLabel, saveProject, toStoredProject, type StoredProject } from './lib/projects';
import { useEditor, type EditorDoc } from './state/editor';
import { DEFAULT_PRINT, DEFAULT_SETTINGS, type PrintSetup, type ViewSettings } from './state/settings';
import { canvasBlob, isPdf, openSource } from './lib/print/client';
import { NEUTRAL_COLOR } from './lib/colorAdjust';
import { photoSceneId } from './lib/backdrops';
import { BOTTLES, CROPS, MAX_BOTTLES, ROOMS, cropAspect, type CropId, type PhotoSet } from './lib/photo';
import { photoItems, photoOf, startColors } from './lib/productPhotos';
import { DEFAULT_PLACEMENT } from './lib/artPlacement';
import { Button } from './components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './components/ui/dialog';
import { Separator } from './components/ui/separator';
import { Slider } from './components/ui/slider';
import { Tabs, TabsList, TabsTrigger } from './components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';

type PanelId = 'product' | 'design' | 'scene' | 'export' | 'print';

/** In the order people work: pick a product, put the design on it, set the scene, take it away. */
const TABS: { id: PanelId; label: string; icon: LucideIcon }[] = [
  { id: 'product', label: 'Product', icon: Box },
  { id: 'design', label: 'Design', icon: PenTool },
  { id: 'scene', label: 'Scene', icon: ImageIcon },
  { id: 'export', label: 'Export', icon: Download },
  { id: 'print', label: 'Print', icon: Printer },
];

/** Longest side of a PDF page drawn for the mockup. */
const ARTWORK_EDGE = 4096;

const SHORTCUTS: [string, string][] = [
  ['Drag', 'Turn the product, or move it with the hand tool'],
  ['Right-drag', 'Move'],
  ['Scroll or pinch', 'Zoom'],
  ['Drag a prop', 'Move it around the scene'],
  ['Double-click', 'Open or close the lid'],
  ['⌘/Ctrl Z', 'Undo'],
  ['⇧ ⌘/Ctrl Z', 'Redo'],
];

const VIEWS: { id: ViewName; label: string }[] = [
  { id: 'front', label: 'Front' },
  { id: 'angle', label: '3/4' },
  { id: 'side', label: 'Side' },
  { id: 'top', label: 'Top' },
];

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Draws a transparent PNG onto a solid color and re-encodes it. */
async function flattenOnColor(dataUrl: string, color: string, type: 'image/png' | 'image/jpeg'): Promise<Blob> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare the export canvas.');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Export failed.'))), type, 0.95),
  );
}

export default function App() {
  const viewportRef = useRef<SceneViewportHandle>(null);
  const { doc, update, replace, undo, redo, canUndo, canRedo } = useEditor();
  const [settings, setSettings] = useState<ViewSettings>(DEFAULT_SETTINGS);
  const [panel, setPanel] = useState<PanelId | null>('product');
  const [dialog, setDialog] = useState<'projects' | 'shortcuts' | null>(null);
  const [panMode, setPanMode] = useState(false);
  /** Share of the height the mockup takes on a phone, once dragged there; null leaves it to the open panel. */
  const [stageShare, setStageShare] = useState<number | null>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [printFile, setPrintFile] = useState<File | null>(null);
  const [printSetup, setPrintSetup] = useState<PrintSetup>(DEFAULT_PRINT);
  /** The label editor is open. */
  const [designing, setDesigning] = useState(false);
  const [layer, setLayer] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [dielineUrl, setDielineUrl] = useState<string | null>(null);

  const basePreset = useMemo(() => getPreset(doc.presetId), [doc.presetId]);
  // Every product comes as a studio photo and as a 3D model.
  const available = useMemo(() => {
    const own = photoOf(basePreset);
    return own && 'studio' in own && doc.photoSet ? { studio: doc.photoSet } : own;
  }, [basePreset, doc.photoSet]);
  const photoSet = available && 'studio' in available ? available.studio : null;
  const photo = available && (doc.view ?? (basePreset.photo ? 'photo' : '3d')) === 'photo' ? available : null;
  const inPhoto = photo !== null;
  // Photos show the standard size.
  const preset = useMemo(() => {
    // The bottles of a studio photo can be changed, and stay in 3D.
    if (basePreset.category === 'bottle' && basePreset.photo && photoSet) {
      const mix = mixPreset(basePreset, photoSet.bottles, photoSet.arrange);
      const { kind } = photoSet.bottles[0];
      return doc.photoSet ? { ...mix, name: photoSet.bottles.every((b) => b.kind === kind) ? BOTTLES[kind].name : 'Mixed bottles' } : mix;
    }
    const model = { ...basePreset, photo: undefined };
    return inPhoto ? model : resolvePreset(model, doc.size);
  }, [basePreset, doc.photoSet, doc.size, inPhoto, photoSet]);
  const photoBottles = useMemo(() => (photoSet ? photoItems(preset, photoSet) : []), [preset, photoSet]);
  const openable = !photo && canOpen(preset);
  const photoColors = available ? (doc.photo ?? (photoSet ? (photoSet.colors ?? ROOMS[photoSet.room].colors) : startColors(basePreset))) : null;
  // The vials of a studio photo keep their cap and liquid in 3D.
  const vialLook = useMemo(
    () => (basePreset.photo && photoColors ? { cap: photoColors.cap, liquid: photoColors.liquid, metal: photoSet?.bottles[0].kind === 'metal' } : null),
    [basePreset, photoColors, photoSet],
  );
  // Only round products have a label to turn.
  const turnable = preset.category === 'bottle' || preset.category === 'set';
  const patchSettings = useCallback(
    (patch: Partial<ViewSettings>) =>
      setSettings((s) => ({
        ...s,
        // Another scene has other props, so they start from their own places.
        ...(patch.backdrop !== undefined && patch.backdrop !== s.backdrop ? { propMoves: {} } : {}),
        ...patch,
      })),
    [],
  );
  const moveProp = useCallback(
    (index: number, shift: [number, number]) => setSettings((s) => ({ ...s, propMoves: { ...s.propMoves, [index]: shift } })),
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  /* ---------------- Artwork object URLs ---------------- */

  // Kept for the whole session (undo can bring back any earlier upload) and revoked on unmount.
  const urlsRef = useRef(new Set<string>());
  useEffect(() => {
    const urls = urlsRef.current;
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, []);
  const makeUrl = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urlsRef.current.add(url);
    return url;
  }, []);

  const docRef = useRef(doc);
  docRef.current = doc;
  const presetRef = useRef(preset);
  presetRef.current = preset;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  /** Another file starts at its own size. */
  const choosePrintFile = useCallback((file: File | null) => {
    setPrintFile(file);
    setPrintSetup((s) => ({ ...s, width: null }));
  }, []);
  const printFileRef = useRef(printFile);
  printFileRef.current = printFile;

  /* ---------------- Label made in the app ---------------- */

  const label = doc.label ?? null;
  const face = labelFace(preset);
  // A line-up shows the products of the design from left to right; everything else the one being edited.
  const products = useMemo(() => {
    if (!label) return [];
    const row = rowFaces(preset).length;
    return row ? Array.from({ length: Math.min(row, label.products.length) }, (_, i) => i) : [label.product];
  }, [label, preset]);
  const labelUrls = useLabelPictures(label, products);
  const artwork = useMemo(() => {
    if (!label) return doc.artwork;
    const next = { ...doc.artwork, [face]: labelUrls[0] ?? null };
    // An upload for one vial goes before the design; with fewer products than vials they start over.
    rowFaces(preset)
      .slice(1)
      .forEach((f, i) => (next[f] ??= labelUrls[(i + 1) % labelUrls.length] ?? null));
    return next;
  }, [label, doc.artwork, face, preset, labelUrls]);
  const changeLabel = useCallback(
    (next: LabelDesign, key?: string) => {
      // A new label on a bottle starts with its text turned to the front instead of the middle of the wrap.
      const starts = !docRef.current.label && (presetRef.current.category === 'bottle' || presetRef.current.category === 'set');
      update({ label: next, ...(starts ? { labelShift: frontTurn(next), placement: DEFAULT_PLACEMENT } : {}) }, key);
    },
    [update],
  );

  // Kept while working, so a closed tab does not lose the design.
  useEffect(() => {
    if (!label?.items.length) return;
    const id = setTimeout(() => {
      labelThumbnail(label)
        .then((thumbnail) => saveLabel({ id: DRAFT_ID, name: 'Last design', updatedAt: Date.now(), thumbnail, design: label }))
        .catch(() => {});
    }, 1200);
    return () => clearTimeout(id);
  }, [label]);

  // The print file follows the label, but is only made when someone goes to print.
  const printedLabel = useRef<LabelDesign | null>(null);
  useEffect(() => {
    if (panel !== 'print' || !label || printedLabel.current === label) return;
    let live = true;
    labelPdf(label).then(
      (file) => {
        if (!live) return;
        printedLabel.current = label;
        choosePrintFile(file);
        setPrintSetup((s) => ({ ...s, bleed: label.bleed }));
      },
      (err: unknown) => {
        console.error(err);
        if (live) setToast('The print file could not be made. Check your connection and try again.');
      },
    );
    return () => {
      live = false;
    };
  }, [panel, label, choosePrintFile]);

  const setArtwork = useCallback(
    async (face: FaceKey, file: File | null) => {
      // An upload, or clearing, on the side of a designed label takes that label's place.
      const dropLabel = docRef.current.label && (face === labelFace(presetRef.current) || face === 'dieline') ? { label: null } : {};
      if (!file) {
        update({ artwork: { ...docRef.current.artwork, [face]: null }, ...dropLabel });
        return;
      }
      let image: Blob = file;
      if (isPdf(file)) {
        try {
          const source = await openSource(file);
          try {
            image = await canvasBlob(await source.draw(0, { edge: ARTWORK_EDGE }, 'rgba(0,0,0,0)'));
            if (source.pages.length > 1) setToast(`Showing page 1 of ${source.pages.length}.`);
          } finally {
            source.close();
          }
        } catch (err) {
          setToast(err instanceof Error ? err.message : `"${file.name}" could not be opened.`);
          return;
        }
      } else if (!file.type.startsWith('image/')) {
        setToast(`"${file.name}" is not a PDF or image.`);
        return;
      }
      update({ artwork: { ...docRef.current.artwork, [face]: makeUrl(image) }, ...dropLabel });
      // The uploaded design is also what goes to the printer; single faces only when there is nothing yet.
      if (face === 'dieline' || face === 'front' || !printFileRef.current) choosePrintFile(file);
    },
    [update, makeUrl, choosePrintFile],
  );

  /** Fills the labels of a line of products in order, with a bottle more where a studio photo has too few. */
  const setRowArtwork = async (files: File[]) => {
    const images: Blob[] = [];
    try {
      for (const file of files) {
        if (images.length >= MAX_BOTTLES) break;
        if (isPdf(file)) {
          const source = await openSource(file);
          try {
            for (let i = 0; i < source.pages.length && images.length < MAX_BOTTLES; i++) images.push(await canvasBlob(await source.draw(i, { edge: ARTWORK_EDGE }, 'rgba(0,0,0,0)')));
          } finally {
            source.close();
          }
        } else if (file.type.startsWith('image/')) images.push(file);
        else setToast(`"${file.name}" is not a PDF or image.`);
      }
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'That file could not be opened.');
      return;
    }
    if (images.length < 2) {
      if (images.length) await setArtwork('front', files.find((f) => isPdf(f) || f.type.startsWith('image/')) ?? files[0]);
      return;
    }
    const change: Partial<EditorDoc> = { label: null };
    let count = rowFaces(preset).length;
    if (basePreset.photo && photoSet && count < images.length) {
      const last = photoSet.bottles[photoSet.bottles.length - 1];
      change.photoSet = { ...photoSet, bottles: images.map((_, i) => photoSet.bottles[i] ?? { ...last }) };
      count = images.length;
    }
    const artwork = { ...docRef.current.artwork };
    images.slice(0, count).forEach((image, i) => (artwork[i ? (`front${i + 1}` as FaceKey) : 'front'] = makeUrl(image)));
    update({ ...change, artwork });
    choosePrintFile(files[0]);
  };

  /* ---------------- Export ---------------- */

  const exportImage = useCallback(async () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    setIsExporting(true);
    // Let the button paint its busy state before the (synchronous) high-res render.
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    try {
      const dataUrl = viewport.capturePNG(settings.exportEdge);
      if (!dataUrl) throw new Error('The 3D viewport is not ready yet.');
      const jpg = settings.exportFormat === 'jpg';
      const blob =
        settings.transparentBg && !jpg
          ? await (await fetch(dataUrl)).blob()
          : await flattenOnColor(
              dataUrl,
              settings.transparentBg ? '#ffffff' : settings.bgColor,
              jpg ? 'image/jpeg' : 'image/png',
            );
      downloadBlob(blob, `${preset.id}-mockup.${jpg ? 'jpg' : 'png'}`);
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setIsExporting(false);
    }
  }, [preset.id, settings]);

  const videoBackground = settings.transparentBg ? '#f5f3ee' : settings.bgColor;
  const recordVideo = useCallback(
    async (mode: VideoMode, seconds: number): Promise<VideoResult> => {
      const viewport = viewportRef.current;
      if (!viewport) throw new Error('The 3D viewport is not ready yet.');
      const { blob, extension } = await viewport.recordVideo({
        mode,
        durationMs: seconds * 1000,
        background: videoBackground,
      });
      return { url: URL.createObjectURL(blob), filename: `${preset.id}-${mode}.${extension}` };
    },
    [preset.id, videoBackground],
  );

  /* ---------------- Dieline ---------------- */

  const dielineBlob = useCallback(
    () =>
      new Blob([dielineSvg(buildDieline(preset), `${preset.name} (${formatDimensions(preset)})`)], {
        type: 'image/svg+xml',
      }),
    [preset],
  );
  const downloadDieline = useCallback(() => downloadBlob(dielineBlob(), `${preset.id}-dieline.svg`), [dielineBlob, preset.id]);
  const template = useMemo(() => {
    const { width, height } = buildDieline(preset);
    return { width, height };
  }, [preset]);
  const toggleOpen = useCallback(
    () => update({ open: doc.open > 0.5 ? 0 : 1 }, 'open'),
    [doc.open, update],
  );

  const changeView = (view: 'photo' | '3d') => {
    update({ view });
    // A studio photo keeps its wall and table in 3D, unless a scene was picked before.
    const free = settings.backdrop === null || settings.backdrop.startsWith('photo:');
    if (view === '3d' && photoColors && basePreset.photo && free) patchSettings({ backdrop: photoSceneId(photoColors.wall, photoColors.table) });
  };

  /**
   * Bottles, room or arrangement of a studio photo. Another room brings its own colors, unless others were picked, and
   * labels move along with their bottle: `order` tells which of the old bottles each new one was.
   */
  const changePhotoSet = (patch: Partial<PhotoSet>, order?: number[]) => {
    if (!photoSet) return;
    const change: Partial<EditorDoc> = { photoSet: { ...photoSet, ...patch } };
    if (patch.room && patch.room !== photoSet.room) {
      const [old, own] = [photoSet.colors ?? ROOMS[photoSet.room].colors, ROOMS[patch.room].colors];
      const picked = doc.photo && (doc.photo.wall !== old.wall || doc.photo.table !== old.table);
      if (picked) change.photo = doc.photo;
      else {
        change.photoSet = { ...photoSet, ...patch, colors: undefined };
        if (doc.photo) change.photo = { ...doc.photo, wall: own.wall, table: own.table };
      }
    }
    if (order) {
      const faces: FaceKey[] = photoBottles.map((b) => b.face);
      const artwork = { ...doc.artwork };
      faces.forEach((face, i) => (artwork[face] = i < order.length ? doc.artwork[faces[order[i]]] : null));
      // Bottles without their own label repeat the first one.
      artwork.front ??= doc.artwork.front;
      change.artwork = artwork;
      if (label && label.products.length > 1) {
        const all = label.products.map((_, i) => i);
        const next = [...order.filter((i) => i < all.length), ...all.filter((i) => !order.includes(i))];
        change.label = { ...label, products: next.map((i) => label.products[i]), product: Math.max(0, next.indexOf(label.product)) };
      }
    }
    update(change);
  };

  const showDieline = () => setDielineUrl(URL.createObjectURL(dielineBlob()));
  const closeDieline = () => {
    if (dielineUrl) URL.revokeObjectURL(dielineUrl);
    setDielineUrl(null);
  };

  /* ---------------- Projects ---------------- */

  const saveCurrentProject = useCallback(async (name: string) => {
    const thumbnail = viewportRef.current?.capturePNG(320) ?? '';
    const { backdrop, propMoves, bgColor, transparentBg } = settingsRef.current;
    await saveProject(await toStoredProject(docRef.current, name, thumbnail, { backdrop, propMoves, bgColor, transparentBg }, printFileRef.current));
    setToast(`Saved "${name}".`);
  }, []);

  const openProject = useCallback(
    (project: StoredProject) => {
      const artwork = { ...docRef.current.artwork };
      (Object.keys(artwork) as FaceKey[]).forEach((face) => {
        const blob = project.artwork[face];
        artwork[face] = blob ? makeUrl(blob) : null;
      });
      // The vial and carton photo used to be a set, with the vial's own label face.
      if (project.doc.presetId === 'PH4' && artwork.label) Object.assign(artwork, { front: artwork.label, front2: artwork.front, label: null });
      const next: EditorDoc = { ...project.doc, artwork };
      replace(next);
      setLayer(null);
      choosePrintFile(project.printFile ?? null);
      if (project.scene) setSettings((s) => ({ ...s, ...project.scene }));
      setDialog(null);
      setToast(`Opened "${project.name}".`);
    },
    [replace, makeUrl, choosePrintFile],
  );

  /* ---------------- Layout ---------------- */

  const panelOpen = panel !== null;
  const canvasOpen = designing && panel === 'design' && label !== null;
  // A wide label sits under the product, a tall one beside it.
  const defaultShare = canvasOpen ? 0.6 : 0.4;
  const share = stageShare ?? defaultShare;
  useEffect(() => setStageShare(null), [canvasOpen]);
  const beside = label !== null && label.width / label.height < 1.25;

  let panelContent: ReactNode = null;
  switch (panel) {
    case 'product':
      panelContent = (
        <ProductPanel
          preset={preset}
          basePreset={basePreset}
          isCustom={doc.size !== null}
          unit={settings.unit}
          onUnitChange={(unit) => patchSettings({ unit })}
          onSelect={(presetId) => {
            if (presetId === doc.presetId) return;
            const { defaultColor: color } = getPreset(presetId);
            // A label stays on the vial when it moves into a set or kit, or out of it.
            const [from, to] = [labelFace(presetRef.current), labelFace(getPreset(presetId))];
            const { artwork } = docRef.current;
            const vials = [presetRef.current, getPreset(presetId)].every((p) => p.category === 'bottle' || p.category === 'set');
            const moved = vials && from !== to && artwork[from] && !artwork[to] ? { artwork: { ...artwork, [to]: artwork[from], [from]: null } } : {};
            // The table of a studio photo was only there for its vials.
            if (!getPreset(presetId).photo && settings.backdrop?.startsWith('photo:')) patchSettings({ backdrop: null });
            // A kit is about the vials inside.
            update({
              presetId,
              size: null,
              photo: null,
              photoSet: null,
              // A studio photo opens as a photo; otherwise the view that was chosen stays.
              ...(getPreset(presetId).photo || basePreset.photo ? { view: undefined } : {}),
              ...moved,
              open: isFittedBox(getPreset(presetId)) ? 1 : 0, ...(color ? { baseColor: color } : {}) });
          }}
          onSize={(size) => update({ size })}
          photo={inPhoto}
          photoSet={basePreset.photo ? photoSet : null}
          liquid={photoColors?.liquid ?? null}
          onPhotoSet={changePhotoSet}
        />
      );
      break;
    case 'design':
      panelContent = designing ? (
        <LabelPanel
          preset={preset}
          design={label}
          onChange={changeLabel}
          selected={layer}
          onSelect={setLayer}
          textRef={textRef}
          onClose={() => setDesigning(false)}
          onPrint={() => setPanel('print')}
          onSave={downloadBlob}
          onMessage={setToast}
        />
      ) : (
        <DesignPanel
          preset={preset}
          artwork={artwork}
          finish={doc.finish}
          baseColor={doc.baseColor}
          onUpload={setArtwork}
          onUploadRow={setRowArtwork}
          onFinish={(finish) => update({ finish })}
          onBaseColor={(baseColor) => update({ baseColor }, 'baseColor')}
          onShowDieline={showDieline}
          onDownloadDieline={downloadDieline}
          labelShift={doc.labelShift ?? 0}
          onLabelShift={(labelShift) => update({ labelShift }, 'labelShift')}
          color={doc.color ?? NEUTRAL_COLOR}
          onColor={(color) => update({ color }, 'color')}
          placement={doc.placement ?? DEFAULT_PLACEMENT}
          onPlacement={(placement) => update({ placement }, 'placement')}
          designed={!!label}
          onDesign={() => setDesigning(true)}
          photo={inPhoto}
        />
      );
      break;
    case 'scene':
      panelContent = photo && photoColors ? (
        <PhotoPanel scene={'studio' in photo ? 'vials' : photo.shot.scene} set={photoSet} onSet={changePhotoSet} colors={photoColors} onColors={(patch) => update({ photo: { ...photoColors, ...patch } }, 'photo')} settings={settings} onChange={patchSettings} />
      ) : (
        <ScenePanel settings={settings} onChange={patchSettings} layoutId={doc.layoutId} onLayout={(layoutId) => update({ layoutId })} lid={openable ? doc.open : null} onLid={(open) => update({ open }, 'open')} />
      );
      break;
    case 'export':
      panelContent = (
        <ExportPanel
          settings={settings}
          onChange={patchSettings}
          onExport={exportImage}
          isExporting={isExporting}
          canOpen={openable}
          photo={inPhoto}
          videoBackground={videoBackground}
          onRecord={recordVideo}
        />
      );
      break;
    case 'print':
      panelContent = (
        <PrintPanel
          file={printFile}
          onFile={choosePrintFile}
          setup={printSetup}
          onSetup={(patch) => setPrintSetup((s) => ({ ...s, ...patch }))}
          color={doc.color ?? NEUTRAL_COLOR}
          template={template}
          onShowOnMockup={
            // A label made here is on the mockup already.
            label && printedLabel.current === label
              ? undefined
              : (file) => void setArtwork(preset.category === 'box' || preset.category === 'set' ? 'dieline' : 'front', file)
          }
          onSave={downloadBlob}
        />
      );
      break;
  }

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full w-full flex-col bg-background text-foreground">
        {/* Top bar */}
        <header className="z-20 flex h-14 shrink-0 items-center gap-3 border-b border-border bg-background px-3 md:px-4">
          <div className="flex min-w-0 items-center">
            <div className="hidden leading-tight sm:block">
              <p className="font-display text-[19px] font-bold tracking-tight text-brand-text">
                MOQZUNO<sup className="ml-0.5 text-[8px]">®</sup>
              </p>
              <p className="text-[11px] text-muted-foreground">Make it look unreal.</p>
            </div>
          </div>

          <div className="flex min-w-0 flex-1 justify-center">
            <button
              type="button"
              onClick={() => setPanel('product')}
              title="Change product"
              className="flex min-w-0 items-center gap-2 h-10 rounded-full border border-border bg-card px-3.5 text-sm md:h-auto md:px-3 md:py-1 shadow-xs outline-none transition hover:border-input focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate font-medium">{preset.name}</span>
              <span className="hidden shrink-0 tabular-nums text-muted-foreground md:inline">
                {formatDimensions(preset, settings.unit)}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <ToolButton label="Undo (Ctrl/⌘ Z)" onClick={undo} disabled={!canUndo} icon={Undo2} />
            <ToolButton label="Redo (Shift Ctrl/⌘ Z)" onClick={redo} disabled={!canRedo} icon={Redo2} />
            <Separator orientation="vertical" className="mx-1 hidden h-6 md:block" />
            <ToolButton label="Saved projects" onClick={() => setDialog('projects')} icon={FolderOpen} />
            <span className="hidden md:block">
              <ToolButton label="Controls and shortcuts" onClick={() => setDialog('shortcuts')} icon={Keyboard} />
            </span>
            <span className="hidden md:block">
              <ToolButton
                label={panelOpen ? 'Hide panel' : 'Show panel'}
                onClick={() => setPanel((p) => (p ? null : 'product'))}
                icon={panelOpen ? PanelRightClose : PanelRightOpen}
              />
            </span>
            <Button
              onClick={exportImage}
              disabled={isExporting}
              aria-label="Download image"
              className="ml-1 h-9 rounded-full px-4 font-display font-bold disabled:cursor-wait"
            >
              {isExporting ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Download data-icon="inline-start" />}
              <span className="hidden sm:inline">
                Download {settings.exportFormat.toUpperCase()} · {exportSizeLabel(settings.exportEdge)}
              </span>
            </Button>
          </div>
        </header>

        <div ref={splitRef} className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div
            style={{ '--stage': `${share * 100}%` } as CSSProperties}
            className={`flex min-w-0 md:h-auto md:min-h-0 md:flex-1 ${panelOpen ? 'h-(--stage) shrink-0 md:shrink' : 'min-h-0 flex-1'} ${beside ? 'flex-row' : 'flex-col'}`}
          >
          {/* Stage */}
          <main
            onDoubleClick={(e) => {
              // Double-click on the stage opens or closes the lid. Ignore clicks on the floating tools.
              if (!openable || (e.target as HTMLElement).closest('button, input, [role=slider]')) return;
              toggleOpen();
            }}
            className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[radial-gradient(ellipse_at_50%_40%,var(--stage-a)_0%,var(--stage-b)_55%,var(--stage-c)_100%)]"
            style={settings.transparentBg ? undefined : { background: settings.bgColor }}
          >
            {/* Subtle dot grid so the stage reads as a canvas. */}
            {settings.transparentBg && (
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(var(--stage-dot)_1px,transparent_1px)] bg-size-[24px_24px] opacity-[0.12]" />
            )}
            {/* On phones the view buttons sit in a row of their own, so they never cover the product. */}
            <div className={`absolute inset-0 md:bottom-0 ${canvasOpen ? '' : 'bottom-12'}`}>
              {photo && photoColors && 'shot' in photo ? (
              <ProductPhoto
                ref={viewportRef}
                shot={photo.shot}
                aspect={cropAspect(doc.crop)}
                preset={preset}
                artwork={artwork}
                // Board and kraft are colors too; gloss and foil depend on the light in the photo.
                finish={doc.finish === 'kraft' || doc.finish === 'corrugated' ? doc.finish : 'matte'}
                baseColor={doc.baseColor}
                labelShift={doc.labelShift ?? 0}
                onLabelShift={turnable ? (labelShift) => update({ labelShift }, 'labelShift') : undefined}
                color={doc.color ?? NEUTRAL_COLOR}
                placement={doc.placement ?? DEFAULT_PLACEMENT}
                colors={photoColors}
                light={settings.lightIntensity}
                panMode={panMode}
              />
              ) : photo && photoColors && photoSet ? (
              <PhotoViewport
                ref={viewportRef}
                set={photoSet}
                items={photoBottles}
                aspect={cropAspect(doc.crop)}
                preset={preset}
                artwork={artwork}
                finish="matte"
                baseColor={doc.baseColor}
                labelShift={doc.labelShift ?? 0}
                onLabelShift={(labelShift) => update({ labelShift }, 'labelShift')}
                color={doc.color ?? NEUTRAL_COLOR}
                placement={doc.placement ?? DEFAULT_PLACEMENT}
                colors={photoColors}
                light={settings.lightIntensity}
                panMode={panMode}
              />
              ) : (
              <SceneViewport
                ref={viewportRef}
                preset={preset}
                artwork={artwork}
                finish={doc.finish}
                baseColor={doc.baseColor}
                layoutId={doc.layoutId}
                open={doc.open}
                labelShift={doc.labelShift ?? 0}
                color={doc.color ?? NEUTRAL_COLOR}
                placement={doc.placement ?? DEFAULT_PLACEMENT}
                settings={settings}
                onPropMove={moveProp}
                panMode={panMode}
                viewOffsetPx={0}
                vialLook={vialLook}
              />
              )}
            </div>

            {/* Photo or 3D */}
            {available && !canvasOpen && (
              <ToggleGroup
                type="single"
                spacing={1}
                value={photo ? 'photo' : '3d'}
                onValueChange={(view) => view && changeView(view as 'photo' | '3d')}
                aria-label="Show as"
                className="absolute left-1/2 top-3 z-10 hidden -translate-x-1/2 rounded-full border border-border bg-card/95 p-1 shadow-sm backdrop-blur-sm md:flex"
              >
                <ViewToggle value="photo" icon={Camera} label="Photo" />
                <ViewToggle value="3d" icon={Rotate3d} label="3D" />
              </ToggleGroup>
            )}

            {/* Canvas tools, left edge */}
            <div className="absolute left-3 top-1/2 z-10 hidden -translate-y-1/2 flex-col md:flex items-center gap-1 rounded-xl border border-border bg-card/90 p-1 shadow-xs backdrop-blur-sm">
              <ToggleGroup
                type="single"
                orientation="vertical"
                spacing={1}
                value={panMode ? 'pan' : 'rotate'}
                onValueChange={(v) => v && setPanMode(v === 'pan')}
              >
                <ToolToggle value="rotate" label={photo ? 'Turn the label' : 'Rotate'} icon={Rotate3d} />
                <ToolToggle value="pan" label="Pan" icon={Hand} />
              </ToggleGroup>
              <Separator className="my-0.5 w-6" />
              <ToolButton label="Zoom in" onClick={() => viewportRef.current?.zoom(1 / 1.2)} icon={Plus} side="right" />
              <ToolButton label="Zoom out" onClick={() => viewportRef.current?.zoom(1.2)} icon={Minus} side="right" />
              <ToolButton label="Fit to view" onClick={() => viewportRef.current?.resetView()} icon={Focus} side="right" />
              {!photo && <Separator className="my-0.5 w-6" />}
              {!photo && <ToolButton
                label={settings.autoRotate ? 'Stop spinning' : 'Spin slowly'}
                onClick={() => patchSettings({ autoRotate: !settings.autoRotate })}
                icon={RefreshCw}
                pressed={settings.autoRotate}
                side="right"
              />}
            </div>

            {/* Views + lid, bottom */}
            <div className={`absolute inset-x-0 bottom-0 z-10 justify-center bg-background md:bottom-4 md:bg-transparent md:px-3 ${!canvasOpen ? 'flex' : photo ? 'hidden' : 'hidden md:flex'}`}>
              <div className="flex h-12 w-full items-center justify-evenly gap-1 overflow-x-auto border-t border-border px-2 md:h-auto md:w-auto md:max-w-full md:justify-start md:rounded-xl md:border md:bg-card/90 md:p-1 md:shadow-xs md:backdrop-blur-sm">
                {/* On phones it stands in the row, clear of the product. */}
                {available && (
                  <ToggleGroup
                    type="single"
                    spacing={1}
                    value={photo ? 'photo' : '3d'}
                    onValueChange={(view) => view && changeView(view as 'photo' | '3d')}
                    aria-label="Show as"
                    className="shrink-0 rounded-full border border-border bg-card p-0.5 md:hidden"
                  >
                    <ViewToggle value="photo" icon={Camera} label="Photo" />
                    <ViewToggle value="3d" icon={Rotate3d} label="3D" />
                  </ToggleGroup>
                )}
                {photo ? (
                  <ToggleGroup
                    type="single"
                    spacing={1}
                    value={doc.crop ?? 'full'}
                    onValueChange={(crop) => crop && update({ crop: crop as CropId })}
                    aria-label="Crop"
                    className="shrink-0"
                  >
                    {CROPS.map((c) => (
                      <ToggleGroupItem key={c.id} value={c.id} className="h-9 rounded-lg px-2.5 text-sm text-muted-foreground data-[state=on]:bg-primary data-[state=on]:text-primary-foreground md:px-3">
                        {c.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                ) : VIEWS.map((v) => (
                  <Button
                    key={v.id}
                    variant="ghost"
                    size="sm"
                    onClick={() => viewportRef.current?.setView(v.id)}
                    className="px-2 text-muted-foreground sm:px-2.5"
                    title={`${v.label} view`}
                  >
                    {v.label}
                  </Button>
                ))}
                {openable && (
                  <>
                    <Separator orientation="vertical" className="mx-1 h-6" />
                    <div className="flex shrink-0 items-center gap-2 md:pr-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={toggleOpen}
                        aria-label={doc.open > 0.5 ? 'Close box' : 'Open box'}
                        className="px-2 text-muted-foreground"
                      >
                        {doc.open > 0.5 ? <PackageOpen data-icon="inline-start" /> : <PackageCheck data-icon="inline-start" />}
                        <span className="hidden sm:inline">{doc.open > 0.5 ? 'Close' : 'Open'}</span>
                      </Button>
                      <Slider
                        min={0}
                        max={1}
                        step={0.01}
                        value={[doc.open]}
                        onValueChange={([open]) => update({ open }, 'open')}
                        className="hidden w-28 shrink-0 md:flex"
                        aria-label="Open the box"
                      />
                    </div>
                  </>
                )}
              </div>
            </div>
          </main>
          {canvasOpen && (
            <div className={`flex min-h-0 min-w-0 flex-1 border-border ${beside ? 'border-l' : 'border-t'}`}>
              <LabelCanvas
                design={label}
                onChange={changeLabel}
                selected={layer}
                onSelect={setLayer}
                onEditText={() => {
                  textRef.current?.focus();
                  textRef.current?.select();
                }}
              />
            </div>
          )}
          </div>

          {/* Inspector, right */}
          {panelOpen ? (
            <aside className="z-10 flex min-h-0 flex-1 flex-col rounded-t-2xl border-t border-border bg-background md:w-[380px] md:flex-none md:rounded-none md:border-l md:border-t-0">
              <SplitHandle area={splitRef} share={share} rest={defaultShare} onChange={setStageShare} />
              <PanelTabs panel={panel} onSelect={setPanel} />
              <div data-panel className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 md:px-5" key={panel}>{panelContent}</div>
            </aside>
          ) : (
            <aside className="z-10 border-t border-border bg-background md:w-16 md:border-l md:border-t-0">
              <PanelTabs panel={null} onSelect={setPanel} compact />
            </aside>
          )}
        </div>

        {toast && (
          <div
            role="status"
            className="fixed left-1/2 top-[68px] z-30 -translate-x-1/2 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-lg"
          >
            {toast}
          </div>
        )}

        <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
          <DialogContent className="gap-4 p-5 sm:max-w-md">
            <DialogHeader className="pr-8">
              <DialogTitle className="text-lg font-semibold">{dialog === 'shortcuts' ? 'Controls and shortcuts' : 'Saved projects'}</DialogTitle>
              <DialogDescription className="text-xs">
                {dialog === 'shortcuts' ? 'How to move around the stage.' : 'Keep this mockup and come back to it later.'}
              </DialogDescription>
            </DialogHeader>
            {dialog === 'shortcuts' ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                {SHORTCUTS.map(([keys, action]) => (
                  <div key={keys} className="contents">
                    <dt className="font-medium">{keys}</dt>
                    <dd className="text-muted-foreground">{action}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <ProjectList onSave={saveCurrentProject} onOpen={openProject} />
            )}
          </DialogContent>
        </Dialog>

        <Dialog open={dielineUrl !== null} onOpenChange={(open) => !open && closeDieline()}>
          <DialogContent className="flex max-h-[calc(100%-2rem)] flex-col gap-3 p-5 sm:max-w-4xl">
            <DialogHeader className="pr-8">
              <DialogTitle className="text-lg font-semibold">Dieline · {preset.id}</DialogTitle>
              <DialogDescription className="text-xs">
                Black = cut, blue dashed = fold, sizes in mm. Design on this template at the same size, then upload it in
                Design.
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-brand-canvas p-4">
              {dielineUrl && (
                <img src={dielineUrl} alt={`${preset.id} dieline`} className="mx-auto max-h-[60vh] w-full object-contain" />
              )}
            </div>
            <DialogFooter>
              <Button onClick={downloadDieline} className="h-9 rounded-full px-4 font-display font-bold">
                <Download data-icon="inline-start" />
                Download SVG
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}

/**
 * Phones only: the grip between the mockup and the panel. Drag it to share out the screen, or tap it to
 * switch between a large mockup and the usual split.
 */
function SplitHandle({
  area,
  share,
  rest,
  onChange,
}: {
  area: RefObject<HTMLDivElement>;
  share: number;
  /** Where the split sits by itself. */
  rest: number;
  onChange: (share: number | null) => void;
}) {
  const drag = useRef<{ y: number; share: number; moved: boolean } | null>(null);
  const move = (next: number) => onChange(Math.min(0.72, Math.max(0.24, next)));
  const toggle = () => onChange(Math.abs(share - rest) < 0.02 ? 0.72 : null);
  return (
    <button
      type="button"
      aria-label="Resize the panel"
      className="flex h-7 w-full shrink-0 cursor-row-resize touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, share, moved: false };
      }}
      onPointerMove={(e) => {
        const from = drag.current;
        const height = area.current?.clientHeight;
        if (!from || !height) return;
        const by = e.clientY - from.y;
        if (Math.abs(by) > 5) from.moved = true;
        if (from.moved) move(from.share + by / height);
      }}
      onPointerCancel={() => (drag.current = null)}
      onClick={() => {
        const dragged = drag.current?.moved;
        drag.current = null;
        if (!dragged) toggle();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        move(share + (e.key === 'ArrowDown' ? 0.05 : -0.05));
      }}
    >
      <span className="h-1.5 w-11 rounded-full bg-input" />
    </button>
  );
}

function PanelTabs({
  panel,
  onSelect,
  compact,
}: {
  panel: PanelId | null;
  onSelect: (id: PanelId) => void;
  compact?: boolean;
}) {
  return (
    <Tabs
      value={panel ?? ''}
      onValueChange={(v) => onSelect(v as PanelId)}
      activationMode="manual"
      orientation={compact ? 'vertical' : 'horizontal'}
      className={compact ? 'p-2' : 'order-last shrink-0 border-t border-border px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] md:order-none md:border-t-0 md:border-b md:p-2'}
    >
      <TabsList
        aria-label="Panels"
        className={`h-auto! w-full gap-1 bg-transparent p-0 ${compact ? 'flex-row justify-around md:flex-col md:justify-start' : ''}`}
      >
        {TABS.map((item) => {
          const Icon = item.icon;
          return (
            <TabsTrigger
              key={item.id}
              value={item.id}
              title={item.label}
              className={`h-auto flex-1 flex-col gap-0.5 rounded-lg px-1 py-1.5 text-xs md:gap-1 md:py-2.5 text-muted-foreground hover:bg-muted data-active:border-transparent! data-active:bg-primary! data-active:text-primary-foreground! data-active:shadow-none ${
                compact ? 'md:w-full md:flex-none' : ''
              }`}
            >
              <Icon className="size-[22px]" strokeWidth={1.75} />
              {item.label}
            </TabsTrigger>
          );
        })}
      </TabsList>
    </Tabs>
  );
}

function ViewToggle({ value, label, icon: Icon }: { value: string; label: string; icon: LucideIcon }) {
  return (
    <ToggleGroupItem
      value={value}
      className="h-10 gap-1.5 rounded-full! px-3 text-sm font-medium text-muted-foreground hover:text-foreground data-[state=on]:bg-primary data-[state=on]:text-primary-foreground md:h-9 md:min-w-24 md:px-4"
    >
      <Icon className="hidden size-4 md:block" strokeWidth={2} />
      {label}
    </ToggleGroupItem>
  );
}

function ToolButton({
  label,
  icon: Icon,
  onClick,
  disabled,
  pressed,
  side = 'bottom',
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  disabled?: boolean;
  /** Set for tools that switch on and off. */
  pressed?: boolean;
  side?: 'bottom' | 'right';
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
          aria-pressed={pressed}
          className={`size-9 hover:text-foreground disabled:opacity-30 ${pressed ? 'bg-primary/15 text-primary' : 'text-foreground/70'}`}
        >
          <Icon className="size-[18px]" strokeWidth={1.75} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function ToolToggle({ value, label, icon: Icon }: { value: string; label: string; icon: LucideIcon }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <ToggleGroupItem
          value={value}
          aria-label={label}
          className="size-9 text-foreground/70 data-[state=on]:bg-primary/15 data-[state=on]:text-primary"
        >
          <Icon className="size-[18px]" strokeWidth={1.75} />
        </ToggleGroupItem>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
