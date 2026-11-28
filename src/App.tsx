import { BrowserRouter, Route, Routes } from "react-router";
import { ConfirmProvider, Toaster } from "./components/ui";
import { Gate } from "./components/lock";
import { Shell } from "./components/shell";
import { ListView } from "./components/list";
import { GeneratorView } from "./components/generator";
import { HealthView } from "./components/health";
import { CodesView } from "./components/codes";
import { SettingsView } from "./components/settings";

export default function App() {
  return (
    <BrowserRouter basename={import.meta.env.BASE_URL}>
      <ConfirmProvider>
        <Gate>
          <Shell>
            <Routes>
              <Route path="/" element={<ListView />} />
              <Route path="/codes" element={<CodesView />} />
              <Route path="/health" element={<HealthView />} />
              <Route path="/generator" element={<GeneratorView />} />
              <Route path="/settings" element={<SettingsView />} />
              <Route path="*" element={<ListView />} />
            </Routes>
          </Shell>
        </Gate>
        <Toaster />
      </ConfirmProvider>
    </BrowserRouter>
  );
}
