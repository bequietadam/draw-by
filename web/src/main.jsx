// main.jsx — SPA entry point (PLAN-react-mvp step 12).
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import '../../public/css/tokens.css';
import '../../public/css/app.css';

createRoot(document.getElementById('root')).render(<App />);