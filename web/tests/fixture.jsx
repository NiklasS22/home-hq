import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import WorkflowEditor from '../src/components/WorkflowEditor';
createRoot(document.getElementById('root')).render(<React.StrictMode><WorkflowEditor storageKey="workflow.test" /></React.StrictMode>);
