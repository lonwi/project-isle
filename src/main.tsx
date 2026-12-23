import { createRoot } from 'react-dom/client'
import { GameApp } from './ui/GameApp.tsx'
import './index.css'

createRoot(document.getElementById('root')!).render(<GameApp />)

