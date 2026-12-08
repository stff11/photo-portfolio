import React from 'react';
import ReactDOM from 'react-dom/client';
import PhotoPortfolio from './photo-portfolio';
import { prefetchPhotos } from './api';

// Start loading the photo list immediately; the component picks up the same request.
prefetchPhotos();

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <PhotoPortfolio />
  </React.StrictMode>
);
