// Admin-only logic. This module (and supabase-js + exifr with it) is loaded lazily,
// so regular visitors never download it.
import { createClient } from '@supabase/supabase-js';
import exifr from 'exifr';

const supabase = createClient(
  process.env.REACT_APP_SUPABASE_URL || 'https://placeholder.supabase.co',
  process.env.REACT_APP_SUPABASE_ANON_KEY || 'placeholder'
);

const CLOUDINARY_CLOUD_NAME = process.env.REACT_APP_CLOUDINARY_NAME;
const CLOUDINARY_UPLOAD_PRESET = process.env.REACT_APP_CLOUDINARY_PRESET;

const UPLOAD_CONCURRENCY = 3;

// ---- Auth -------------------------------------------------------------------------

export const getUser = async () => {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user ?? null;
};

export const onAuthChange = (callback) => {
  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((_event, session) => callback(session?.user ?? null));
  return () => subscription.unsubscribe();
};

export const login = (email, password) => supabase.auth.signInWithPassword({ email, password });

export const logout = () => supabase.auth.signOut();

// ---- Helpers ----------------------------------------------------------------------

// SHA-256 of the file, used for duplicate detection.
const computeFileHash = async (file) => {
  const buffer = await file.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
};

const reverseGeocode = async (latitude, longitude) => {
  try {
    // Serverless function avoids CORS issues with Nominatim
    const response = await fetch(`/.netlify/functions/geocode?lat=${latitude}&lon=${longitude}`);
    if (!response.ok) {
      console.error('Geocoding failed:', response.status);
      return null;
    }
    const data = await response.json();
    return data.location;
  } catch (error) {
    console.error('Geocoding error:', error);
    return null;
  }
};

// Parse EXIF/IPTC/XMP once per file (previously the file was parsed three separate times).
// Returns only what we need: keywords (comma string), GPS coordinates and the taken-date.
export const readExif = async (file) => {
  const result = { keywords: '', latitude: null, longitude: null, photoDate: null };
  try {
    const exif = await exifr.parse(file, { gps: true, iptc: true, xmp: true });
    if (!exif) return result;

    const keywords =
      exif.Keywords || exif.Subject || exif.Category || exif.SupplementalCategories || [];
    if (keywords && keywords.length > 0) {
      result.keywords = Array.isArray(keywords) ? keywords.join(', ') : keywords;
    }

    if (exif.latitude && exif.longitude) {
      result.latitude = exif.latitude;
      result.longitude = exif.longitude;
    }

    result.photoDate = exif.DateTimeOriginal || exif.CreateDate || exif.DateTime || null;
  } catch (error) {
    console.error('Error reading EXIF:', error);
  }
  return result;
};

// Tags are case-insensitive: "flower", "Flower" and " FLOWER " are the same tag.
// New tags are stored with a capital first letter.
const normalizeTagName = (name) => {
  const n = name.trim();
  return n.charAt(0).toUpperCase() + n.slice(1);
};

// Resolve a comma-separated tag string to tag ids with a constant number of requests,
// matching existing tags ignoring case (was: 2-3 sequential requests per tag, case-sensitive).
const resolveTagIds = async (tagString) => {
  const wanted = new Map(); // lower-case key -> display name
  tagString
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .forEach((t) => {
      if (!wanted.has(t.toLowerCase())) wanted.set(t.toLowerCase(), normalizeTagName(t));
    });
  if (wanted.size === 0) return [];

  const loadTags = async () => {
    const { data, error } = await supabase.from('tags').select('id,name');
    if (error) throw error;
    return data;
  };

  let existing = await loadTags();
  const have = new Set(existing.map((t) => t.name.trim().toLowerCase()));
  const missing = [...wanted].filter(([key]) => !have.has(key)).map(([, name]) => ({ name }));

  if (missing.length > 0) {
    // ignoreDuplicates keeps this safe if two uploads create the same tag at the same moment
    const { error } = await supabase
      .from('tags')
      .upsert(missing, { onConflict: 'name', ignoreDuplicates: true });
    if (error && error.code !== '23505') throw error;
    existing = await loadTags();
  }

  // If legacy duplicates still exist in the DB, use one id per name.
  const ids = new Map();
  existing.forEach((t) => {
    const key = t.name.trim().toLowerCase();
    if (wanted.has(key) && !ids.has(key)) ids.set(key, t.id);
  });
  return [...ids.values()];
};

const linkTags = async (photoId, tagString) => {
  const tagIds = await resolveTagIds(tagString);
  if (tagIds.length === 0) return;
  const { error } = await supabase
    .from('photo_tags')
    .insert(tagIds.map((tagId) => ({ photo_id: photoId, tag_id: tagId })));
  if (error) throw error;
};

// ---- Upload -----------------------------------------------------------------------

// Uploads one file. Returns true if the photo was added, false if skipped as a duplicate.
const uploadOne = async (fileData) => {
  const { file } = fileData;

  // Hash + (already parsed) EXIF
  const fileHash = await computeFileHash(file);
  const meta = fileData.meta || (await readExif(file));

  const { data: existingPhoto } = await supabase
    .from('photos')
    .select('id')
    .eq('file_hash', fileHash)
    .maybeSingle();

  if (existingPhoto) {
    alert(`Photo "${file.name}" already exists in the portfolio`);
    return false;
  }

  // Geocode and Cloudinary upload are independent – run them together.
  const geocodePromise =
    meta.latitude && meta.longitude ? reverseGeocode(meta.latitude, meta.longitude) : Promise.resolve(null);

  const formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
  formData.append('quality', 'auto:best');
  formData.append('resource_type', 'image');

  const cloudinaryPromise = fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`, {
    method: 'POST',
    body: formData,
  }).then((res) => {
    if (!res.ok) throw new Error('Cloudinary upload failed');
    return res.json();
  });

  const [location, cloudinaryData] = await Promise.all([geocodePromise, cloudinaryPromise]);

  const { data: photo, error } = await supabase
    .from('photos')
    .insert({
      cloudinary_url: cloudinaryData.secure_url,
      cloudinary_public_id: cloudinaryData.public_id,
      title: fileData.title || file.name,
      description: fileData.description,
      file_hash: fileHash,
      location,
      photo_date: meta.photoDate,
    })
    .select()
    .single();

  if (error) throw error;

  await linkTags(photo.id, fileData.tags || '');
  return true;
};

// Uploads all pending files with limited concurrency.
// onFileDone(index) is called for each file that finished successfully.
export const uploadPhotos = async (files, onFileDone) => {
  const queue = files.map((fileData, index) => ({ fileData, index })).filter((f) => !f.fileData.uploaded);

  const worker = async () => {
    while (queue.length > 0) {
      const { fileData, index } = queue.shift();
      try {
        const added = await uploadOne(fileData);
        if (added) onFileDone(index);
      } catch (error) {
        alert(`Upload failed for ${fileData.file.name}: ${error.message}`);
        console.error(error);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, queue.length) }, worker));
};

// ---- Edit / delete ----------------------------------------------------------------

export const updatePhoto = async (photo) => {
  const { error } = await supabase
    .from('photos')
    .update({ title: photo.title, description: photo.description })
    .eq('id', photo.id);
  if (error) throw error;

  await supabase.from('photo_tags').delete().eq('photo_id', photo.id);
  await linkTags(photo.id, photo.tags);
};

export const deletePhoto = async (photo) => {
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session) throw new Error('You must be logged in to delete photos');

  const apiEndpoint = window.location.hostname.includes('netlify.app')
    ? '/.netlify/functions/delete-photo'
    : '/api/delete-photo';

  const response = await fetch(apiEndpoint, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({
      id: photo.id,
      cloudinary_public_id: photo.cloudinary_public_id,
    }),
  });

  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Delete failed');
};
