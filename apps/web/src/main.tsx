import { lazy, StrictMode, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Route, Router, Switch, useLocation } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import '@fontsource-variable/anek-latin/wdth.css';
import './styles.css';

// Each screen is its own download, so a patient on 3G never pays for the 3D page.
const Landing = lazy(() => import('./landing/Landing.tsx'));
const Demo = lazy(() => import('./demo/Demo.tsx'));
const DeskPage = __PREVIEW__ ? Demo : lazy(() => import('./desk/DeskPage.tsx'));
const PatientPage = lazy(() => import('./patient/PatientPage.tsx'));
const ConnectPage = lazy(() => import('./connect/ConnectPage.tsx'));
const PosterPage = lazy(() => import('./connect/PosterPage.tsx'));
const BoardPage = lazy(() => import('./board/BoardPage.tsx'));

const preview = __PREVIEW__ ? memoryLocation({ path: location.hash === '#demo' ? '/demo' : '/' }) : undefined;

function ScrollToTop() {
  const [path] = useLocation();
  useEffect(() => { scrollTo(0, 0); }, [path]);
  return null;
}

function App() {
  return (
    <Router {...(preview && { hook: preview.hook })}>
      <ScrollToTop />
      <Suspense fallback={null}>
        <Switch>
          <Route path="/"><Landing /></Route>
          <Route path="/demo"><Demo /></Route>
          <Route path="/desk"><DeskPage /></Route>
          <Route path="/t/:token">{(p) => <PatientPage key={p.token} token={p.token} />}</Route>
          <Route path="/c/:code/poster">{(p) => <PosterPage code={p.code} />}</Route>
          <Route path="/c/:code?">{(p) => <ConnectPage key={p.code} code={p.code} />}</Route>
          <Route path="/tv/:clinic">{(p) => <BoardPage key={p.clinic} clinic={p.clinic} />}</Route>
          <Route><main className="lost"><h1>Page not found</h1><a className="button" href="/">Go to Turnwise</a></main></Route>
        </Switch>
      </Suspense>
    </Router>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

if (!__PREVIEW__ && import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js');
