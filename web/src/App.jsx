import { Navigate, Route, Routes } from 'react-router-dom';
import Landing from '@/pages/Landing';
import Login from '@/pages/Login';
import DesktopLink from '@/pages/DesktopLink';
import AppShell from '@/app/AppShell';
import Overview from '@/app/Overview';
import Onboarding from '@/app/Onboarding';
import Memory from '@/app/Memory';
import Instructions from '@/app/Instructions';
import ConnectedApps from '@/app/ConnectedApps';
import Permissions from '@/app/Permissions';
import Approvals from '@/app/Approvals';
import Activity from '@/app/Activity';
import Tasks from '@/app/Tasks';
import Settings from '@/app/Settings';

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/desktop-link" element={<DesktopLink />} />
      <Route path="/app" element={<AppShell />}>
        <Route index element={<Overview />} />
        <Route path="onboarding" element={<Onboarding />} />
        <Route path="memory" element={<Memory />} />
        <Route path="instructions" element={<Instructions />} />
        <Route path="apps" element={<ConnectedApps />} />
        <Route path="permissions" element={<Permissions />} />
        <Route path="approvals" element={<Approvals />} />
        <Route path="activity" element={<Activity />} />
        <Route path="tasks" element={<Tasks />} />
        <Route path="settings" element={<Settings />} />
        <Route path="*" element={<Navigate to="/app" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
