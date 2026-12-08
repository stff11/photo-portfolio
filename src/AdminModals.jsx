// Login / Upload / Edit modals. Lazy-loaded together with admin.js (supabase-js, exifr).
import React, { useState, useEffect, useRef } from 'react';
import { login, readExif, uploadPhotos, updatePhoto } from './admin';

const AdminModals = ({
  showLogin,
  showUpload,
  editingPhoto,
  setEditingPhoto,
  onCloseLogin,
  onCloseUpload,
  onPhotosChanged,
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [uploadFiles, setUploadFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  // Revoke preview object URLs when the whole list goes away (unmount) – not on every change.
  const filesRef = useRef(uploadFiles);
  filesRef.current = uploadFiles;
  useEffect(
    () => () => {
      filesRef.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    },
    []
  );

  // Auth
  const handleLogin = async (e) => {
    e.preventDefault();
    const { error } = await login(email, password);
    if (error) alert(error.message);
    else onCloseLogin();
  };

  // Files
  const addFiles = async (files) => {
    const newFiles = await Promise.all(
      files.map(async (file) => {
        const meta = await readExif(file); // parsed once, reused at upload time
        return {
          file,
          meta,
          preview: URL.createObjectURL(file),
          title: '',
          description: '',
          tags: meta.keywords, // pre-fill with EXIF keywords if available
          uploaded: false,
        };
      })
    );
    setUploadFiles((prev) => [...prev, ...newFiles]);
  };

  const handleFileSelect = (e) => addFiles(Array.from(e.target.files));

  const removeFile = (index) => {
    setUploadFiles((prev) => {
      const file = prev[index];
      if (file?.preview) URL.revokeObjectURL(file.preview);
      return prev.filter((_, i) => i !== index);
    });
  };

  const updateFileMetadata = (index, field, value) => {
    setUploadFiles((prev) => prev.map((f, i) => (i === index ? { ...f, [field]: value } : f)));
  };

  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') setDragActive(true);
    else if (e.type === 'dragleave') setDragActive(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFiles(Array.from(e.dataTransfer.files));
    }
  };

  const handleUpload = async () => {
    if (uploadFiles.length === 0) return;
    setUploading(true);
    try {
      await uploadPhotos(uploadFiles, (index) => updateFileMetadata(index, 'uploaded', true));
    } finally {
      setUploading(false);
    }

    onPhotosChanged();

    // Clear uploaded files (after a moment, so the ✓ is visible)
    setTimeout(() => {
      setUploadFiles((prev) => {
        prev.filter((f) => f.uploaded).forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
        return prev.filter((f) => !f.uploaded);
      });
    }, 1000);
  };

  const handleEdit = async () => {
    if (!editingPhoto) return;
    try {
      await updatePhoto(editingPhoto);
      setEditingPhoto(null);
      onPhotosChanged();
    } catch (error) {
      alert('Update failed: ' + error.message);
    }
  };

  return (
    <>
      {/* Login Modal */}
      {showLogin && (
        <div className="modal-overlay" onClick={onCloseLogin}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <h2 className="modal-title">Admin Login</h2>
            <form onSubmit={handleLogin} className="login-form">
              <input
                type="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
              <input
                type="password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button type="submit" className="btn-primary">
                Login
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Upload Modal */}
      {showUpload && (
        <div className="modal-overlay" onClick={onCloseUpload}>
          <div className="modal-content wide" onClick={(e) => e.stopPropagation()}>
            <h2 className="modal-title">Upload Photos</h2>

            <div
              className={`dropzone ${dragActive ? 'active' : ''}`}
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
            >
              <p className="dropzone-text">Drag & drop photos here</p>
              <p className="dropzone-subtext">or</p>
              <label className="btn-primary" style={{ display: 'inline-block', cursor: 'pointer' }}>
                Choose Files
                <input
                  type="file"
                  multiple
                  accept="image/*"
                  onChange={handleFileSelect}
                  style={{ display: 'none' }}
                />
              </label>
            </div>

            {uploadFiles.length > 0 && (
              <div className="file-list">
                {uploadFiles.map((fileData, index) => (
                  <div key={fileData.preview} className={`file-upload-item ${fileData.uploaded ? 'uploaded' : ''}`}>
                    <img src={fileData.preview} alt="Preview" className="file-preview" />
                    <div className="file-metadata">
                      <div className="file-header">
                        <strong>{fileData.file.name}</strong>
                        {fileData.uploaded ? (
                          <span className="upload-success">✓</span>
                        ) : (
                          <button type="button" onClick={() => removeFile(index)} className="remove-btn">
                            ×
                          </button>
                        )}
                      </div>
                      <input
                        type="text"
                        placeholder="Title"
                        value={fileData.title}
                        onChange={(e) => updateFileMetadata(index, 'title', e.target.value)}
                        disabled={fileData.uploaded}
                      />
                      <textarea
                        placeholder="Description"
                        value={fileData.description}
                        onChange={(e) => updateFileMetadata(index, 'description', e.target.value)}
                        rows={2}
                        disabled={fileData.uploaded}
                      />
                      <input
                        type="text"
                        placeholder="Tags (comma-separated)"
                        value={fileData.tags}
                        onChange={(e) => updateFileMetadata(index, 'tags', e.target.value)}
                        disabled={fileData.uploaded}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="modal-actions">
              <button
                onClick={handleUpload}
                disabled={uploadFiles.length === 0 || uploading}
                className={`btn-primary ${uploadFiles.length === 0 || uploading ? 'btn-disabled' : ''}`}
              >
                {uploading ? 'Uploading...' : 'Upload All'}
              </button>
              <button onClick={onCloseUpload} className="btn-secondary">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {editingPhoto && (
        <div className="modal-overlay" onClick={() => setEditingPhoto(null)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <h2 className="modal-title">Edit Photo</h2>
            <div className="edit-form">
              <input
                type="text"
                placeholder="Title"
                value={editingPhoto.title || ''}
                onChange={(e) => setEditingPhoto({ ...editingPhoto, title: e.target.value })}
              />
              <textarea
                placeholder="Description"
                value={editingPhoto.description || ''}
                onChange={(e) => setEditingPhoto({ ...editingPhoto, description: e.target.value })}
                rows={4}
              />
              <input
                type="text"
                placeholder="Tags (comma-separated)"
                value={editingPhoto.tags}
                onChange={(e) => setEditingPhoto({ ...editingPhoto, tags: e.target.value })}
              />
              <button onClick={handleEdit} className="btn-primary">
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default AdminModals;
