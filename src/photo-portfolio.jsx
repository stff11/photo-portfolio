import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  lazy,
  Suspense,
} from 'react';
import {
  fetchPhotos,
  getCachedPhotos,
  hasStoredSession,
  getThumbUrl,
  getThumbSrcSet,
  getFullUrl,
} from './api';
import './photo-portfolio.css';

// Admin UI (login/upload/edit) pulls in supabase-js + exifr, so it is only fetched when needed.
const AdminModals = lazy(() => import('./AdminModals'));
const loadAdminModule = () => import('./admin');

// Helper to capitalize first letter
const capitalize = (str) => str.charAt(0).toUpperCase() + str.slice(1);

const collator = new Intl.Collator();

// Grid is 1 column up to ~880px, 2 up to ~1310px, then 3 (see .gallery-grid in the CSS).
const THUMB_SIZES = '(max-width: 879px) 100vw, (max-width: 1311px) 50vw, 33vw';

// ---------------------------------------------------------------------------------
// Gallery card – memoized so typing in the search box or opening modals doesn't
// re-render every photo in the grid.
// ---------------------------------------------------------------------------------
const PhotoCard = React.memo(function PhotoCard({ photo, index, isAdmin, onOpen, onEdit, onDelete }) {
  const handleLoad = (e) => {
    const img = e.target;
    if (img.naturalWidth > img.naturalHeight) img.classList.add('landscape');
    else if (img.naturalWidth < img.naturalHeight) img.classList.add('portrait');
    else img.classList.add('square');
  };

  // If the DB knows the dimensions, reserve the space up-front (no layout shift).
  const style = photo.width && photo.height ? { aspectRatio: `${photo.width} / ${photo.height}` } : undefined;

  return (
    <div className="photo-card" style={style} onClick={() => onOpen(index)}>
      <img
        src={getThumbUrl(photo.cloudinary_url, 800)}
        srcSet={getThumbSrcSet(photo.cloudinary_url)}
        sizes={THUMB_SIZES}
        alt={photo.title || 'Portfolio photo'}
        loading={index < 3 ? 'eager' : 'lazy'}
        fetchpriority={index < 3 ? 'high' : 'auto'}
        decoding="async"
        onLoad={handleLoad}
      />

      {/* Thumbnail overlay with location and description */}
      {(photo.location || photo.description) && (
        <div className="photo-overlay">
          {photo.location && <p className="photo-location">📍 {photo.location}</p>}
          {photo.description && <p className="photo-description">{photo.description}</p>}
        </div>
      )}

      {isAdmin && (
        <div className="admin-controls">
          <button
            className="admin-btn"
            onClick={(e) => {
              e.stopPropagation();
              onEdit(photo);
            }}
          >
            Edit
          </button>
          <button
            className="admin-btn"
            onClick={(e) => {
              e.stopPropagation();
              onDelete(photo);
            }}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
});

const PhotoPortfolio = () => {
  // Show last visit's photos instantly (if any) while fresh data loads.
  const [photos, setPhotos] = useState(() => getCachedPhotos() || []);
  const [loading, setLoading] = useState(photos.length === 0);

  const [user, setUser] = useState(null);
  const [admin, setAdmin] = useState(null); // lazily loaded admin module
  const adminRef = useRef(null);
  const adminPromiseRef = useRef(null);

  const [showLogin, setShowLogin] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [showLightbox, setShowLightbox] = useState(false);
  const [currentPhotoIndex, setCurrentPhotoIndex] = useState(0);
  const [editingPhoto, setEditingPhoto] = useState(null);
  const [loadedId, setLoadedId] = useState(null); // id of the photo whose full image has loaded
  const [searchQuery, setSearchQuery] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedFilters, setSelectedFilters] = useState([]); // Array of {type, value, label}
  const [sortOrder, setSortOrder] = useState('date-taken'); // 'date-taken', 'date-added', 'random', 'location'
  const [shuffleKey, setShuffleKey] = useState(0);

  const year = new Date().getFullYear();

  // ---- Admin module (lazy) -------------------------------------------------------
  const loadAdmin = useCallback(() => {
    if (!adminPromiseRef.current) {
      adminPromiseRef.current = loadAdminModule().then((mod) => {
        adminRef.current = mod;
        setAdmin(mod);
        return mod;
      });
    }
    return adminPromiseRef.current;
  }, []);

  // Only load the admin code up-front if this browser already has a session.
  useEffect(() => {
    if (hasStoredSession()) loadAdmin();
  }, [loadAdmin]);

  // Once loaded, track auth state.
  useEffect(() => {
    if (!admin) return;
    let active = true;
    admin.getUser().then((u) => active && setUser(u));
    const unsubscribe = admin.onAuthChange(setUser);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [admin]);

  // ---- Photos --------------------------------------------------------------------
  const refreshPhotos = useCallback(async () => {
    try {
      setPhotos(await fetchPhotos({ force: true }));
    } catch (error) {
      console.error(error);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchPhotos()
      .then((fresh) => active && setPhotos(fresh))
      .catch((error) => console.error(error))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  // ---- Derived data (computed once per photo set, not on every render) -------------
  const { allTags, allLocations, allCountries, tagCounts, locationCounts, countryCounts } = useMemo(() => {
    const tagMap = new Map();
    const tagCounts = new Map();
    photos.forEach((p) =>
      p.tags.forEach((t) => {
        if (!tagMap.has(t.id)) tagMap.set(t.id, t);
        tagCounts.set(t.id, (tagCounts.get(t.id) || 0) + 1);
      })
    );

    const allLocations = [...new Set(photos.map((p) => p.location).filter(Boolean))];
    // Country = text after the last comma
    const allCountries = [
      ...new Set(
        allLocations
          .map((loc) => {
            const parts = loc.split(',').map((p) => p.trim());
            return parts[parts.length - 1];
          })
          .filter(Boolean)
      ),
    ];

    const countOf = (needle) => {
      const n = needle.toLowerCase();
      let c = 0;
      for (const p of photos) if (p._locationLower && p._locationLower.includes(n)) c++;
      return c;
    };
    const locationCounts = new Map(allLocations.map((l) => [l, countOf(l)]));
    const countryCounts = new Map(allCountries.map((c) => [c, countOf(c)]));

    return {
      allTags: [...tagMap.values()],
      allLocations,
      allCountries,
      tagCounts,
      locationCounts,
      countryCounts,
    };
  }, [photos]);

  // Filter photos (AND across types, OR within the same type)
  const filteredPhotos = useMemo(() => {
    if (selectedFilters.length === 0) return photos;

    const tagFilters = selectedFilters.filter((f) => f.type === 'tag').map((f) => f.value.toLowerCase());
    const locationFilters = selectedFilters.filter((f) => f.type === 'location').map((f) => f.value.toLowerCase());

    return photos.filter((photo) => {
      const matchesTags = tagFilters.length === 0 || tagFilters.some((name) => photo._tagNames.includes(name));
      const matchesLocation =
        locationFilters.length === 0 ||
        (photo._locationLower && locationFilters.some((value) => photo._locationLower.includes(value)));
      return matchesTags && matchesLocation;
    });
  }, [photos, selectedFilters]);

  // One random rank per photo, regenerated only when the user picks "Random" –
  // previously Math.random() ran inside the comparator, so the grid reshuffled on
  // every re-render (e.g. each keystroke in the search box).
  const randomRank = useMemo(
    () => new Map(photos.map((p) => [p.id, Math.random()])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [photos, shuffleKey]
  );

  const sortedPhotos = useMemo(() => {
    const list = [...filteredPhotos];
    switch (sortOrder) {
      case 'date-taken': // photo_date (newest first), falling back to created_at
        return list.sort((a, b) => b._taken - a._taken);
      case 'date-added':
        return list.sort((a, b) => b._added - a._added);
      case 'location':
        return list.sort((a, b) => collator.compare(a.location || 'zzz', b.location || 'zzz'));
      case 'random':
        return list.sort((a, b) => randomRank.get(a.id) - randomRank.get(b.id));
      default:
        return list;
    }
  }, [filteredPhotos, sortOrder, randomRank]);

  // ---- Search suggestions --------------------------------------------------------
  const suggestions = useMemo(() => {
    if (!searchQuery || searchQuery.length < 2) return [];

    const query = searchQuery.toLowerCase();
    const result = [];

    // Matching tags (exclude already selected)
    allTags.forEach((tag) => {
      const alreadySelected = selectedFilters.some(
        (f) => f.type === 'tag' && f.value.toLowerCase() === tag.name.toLowerCase()
      );
      if (!alreadySelected && tag.name.toLowerCase().includes(query)) {
        result.push({
          type: 'tag',
          label: capitalize(tag.name),
          value: tag.name,
          count: tagCounts.get(tag.id) || 0,
        });
      }
    });

    // Matching countries (exclude already selected)
    allCountries.forEach((country) => {
      const alreadySelected = selectedFilters.some(
        (f) => f.type === 'location' && f.value.toLowerCase() === country.toLowerCase()
      );
      if (!alreadySelected && country.toLowerCase().includes(query)) {
        result.push({ type: 'location', label: country, value: country, count: countryCounts.get(country) });
      }
    });

    // Matching specific locations (cities) – only if not already covered by a country
    allLocations.forEach((location) => {
      const alreadySelected = selectedFilters.some(
        (f) => f.type === 'location' && location.toLowerCase().includes(f.value.toLowerCase())
      );
      if (!alreadySelected && location.toLowerCase().includes(query)) {
        const isDuplicate = result.some((s) => s.type === 'location' && location.includes(s.value));
        if (!isDuplicate) {
          result.push({ type: 'location', label: location, value: location, count: locationCounts.get(location) });
        }
      }
    });

    return result.slice(0, 8);
  }, [searchQuery, selectedFilters, allTags, allCountries, allLocations, tagCounts, countryCounts, locationCounts]);

  const handleSearchSelect = (suggestion) => {
    setSelectedFilters((prev) => [...prev, suggestion]);
    setSearchQuery('');
    setShowSuggestions(false);
  };

  const removeFilter = (index) => setSelectedFilters((prev) => prev.filter((_, i) => i !== index));

  const clearAllFilters = () => {
    setSelectedFilters([]);
    setSearchQuery('');
  };

  const handleSortChange = (e) => {
    const value = e.target.value;
    setSortOrder(value);
    if (value === 'random') setShuffleKey((k) => k + 1);
  };

  // ---- Admin actions -------------------------------------------------------------
  const handleAdminClick = async () => {
    await loadAdmin();
    setShowLogin(true);
  };

  const handleLogout = async () => {
    const mod = await loadAdmin();
    await mod.logout();
  };

  const handleEditClick = useCallback((photo) => {
    setEditingPhoto({ ...photo, tags: photo.tags.map((t) => capitalize(t.name)).join(', ') });
  }, []);

  const handleDelete = useCallback(
    async (photo) => {
      if (!window.confirm('Delete this photo?')) return;
      try {
        await adminRef.current.deletePhoto(photo);
        refreshPhotos();
      } catch (error) {
        alert('Delete failed: ' + error.message);
        console.error('Delete error:', error);
      }
    },
    [refreshPhotos]
  );

  // ---- Lightbox ------------------------------------------------------------------
  const count = sortedPhotos.length;

  const openLightbox = useCallback((index) => {
    setCurrentPhotoIndex(index);
    setShowLightbox(true);

    if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().catch((err) => {
        console.log('Fullscreen request failed:', err);
      });
    }
  }, []);

  const nextPhoto = useCallback(() => {
    setCurrentPhotoIndex((prev) => (prev + 1) % count);
  }, [count]);

  const prevPhoto = useCallback(() => {
    setCurrentPhotoIndex((prev) => (prev - 1 + count) % count);
  }, [count]);

  const closeLightbox = useCallback(() => {
    setShowLightbox(false);
    if (document.fullscreenElement) document.exitFullscreen();
  }, []);

  // Swipe (touch) + trackpad (wheel) navigation
  const touchStartX = useRef(null);
  const scrollAccumulator = useRef(0);
  const isThrottled = useRef(false); // prevents double-swipes from trackpad momentum
  const touchMinDistance = 50;

  const handleTouchStart = (e) => {
    touchStartX.current = e.touches[0].clientX;
  };

  const handleTouchEnd = (e) => {
    if (!touchStartX.current) return;
    const distance = touchStartX.current - e.changedTouches[0].clientX;
    if (distance > touchMinDistance) nextPhoto();
    else if (distance < -touchMinDistance) prevPhoto();
    touchStartX.current = null;
  };

  const handleWheel = (e) => {
    if (!showLightbox || isThrottled.current) return;

    if (Math.abs(e.deltaX) > 5) {
      scrollAccumulator.current += e.deltaX;

      if (Math.abs(scrollAccumulator.current) > 100) {
        if (scrollAccumulator.current > 0) nextPhoto();
        else prevPhoto();

        scrollAccumulator.current = 0;
        isThrottled.current = true;
        setTimeout(() => {
          isThrottled.current = false;
        }, 600); // ignore trackpad inertia
      }
    } else {
      // Bleed off stale horizontal distance once the user stops moving sideways
      scrollAccumulator.current *= 0.8;
    }
  };

  useEffect(() => {
    if (!showLightbox) {
      scrollAccumulator.current = 0;
      isThrottled.current = false;
    }
  }, [showLightbox]);

  useEffect(() => {
    scrollAccumulator.current = 0;
  }, [currentPhotoIndex]);

  // Preload next and previous images for instant switching
  useEffect(() => {
    if (!showLightbox || count === 0) return;
    const nextIdx = (currentPhotoIndex + 1) % count;
    const prevIdx = (currentPhotoIndex - 1 + count) % count;
    [nextIdx, prevIdx].forEach((idx) => {
      const img = new Image();
      img.src = getFullUrl(sortedPhotos[idx].cloudinary_url);
    });
  }, [currentPhotoIndex, showLightbox, sortedPhotos, count]);

  // Keyboard navigation (listener only exists while the lightbox is open)
  useEffect(() => {
    if (!showLightbox) return;
    const handleKeyDown = (e) => {
      if (e.key === 'ArrowRight') nextPhoto();
      if (e.key === 'ArrowLeft') prevPhoto();
      if (e.key === 'Escape') closeLightbox();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showLightbox, nextPhoto, prevPhoto, closeLightbox]);

  const currentPhoto = showLightbox ? sortedPhotos[currentPhotoIndex] : null;
  const imageLoaded = currentPhoto ? loadedId === currentPhoto.id : false;

  return (
    <div>
      {/* Header */}
      <header className="header">
        <div className="header-content">
          <h1 className="site-title">ATELIER</h1>

          <div className="header-actions">
            {user && (
              <button className="btn-primary" onClick={() => setShowUpload(true)}>
                Upload
              </button>
            )}

            {user ? (
              <button className="btn-secondary" onClick={handleLogout}>
                Logout
              </button>
            ) : (
              <button className="btn-secondary" onClick={handleAdminClick}>
                Admin
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Search Bar */}
      <div className="search-bar">
        <div className="search-container">
          {/* Selected Filters as Chips */}
          {selectedFilters.length > 0 && (
            <div className="filter-chips">
              {selectedFilters.map((filter, index) => (
                <div key={`${filter.type}:${filter.value}`} className="filter-chip">
                  <span className="chip-icon">{filter.type === 'tag' ? '🏷️' : '📍'}</span>
                  <span className="chip-label">{filter.label}</span>
                  <button className="chip-remove" onClick={() => removeFilter(index)} aria-label="Remove filter">
                    ×
                  </button>
                </div>
              ))}
              <button className="clear-all-btn" onClick={clearAllFilters}>
                Clear all
              </button>
            </div>
          )}

          {/* Search Input + Sort Dropdown on Same Row */}
          <div className="search-and-sort-row">
            <div className="search-input-wrapper">
              <input
                type="text"
                className="search-input"
                placeholder={
                  selectedFilters.length > 0 ? 'Add another category or location...' : 'Search by category or location...'
                }
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setShowSuggestions(true);
                }}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    setShowSuggestions(false);
                  }
                }}
              />
              {searchQuery && (
                <button className="search-clear" onClick={() => setSearchQuery('')} aria-label="Clear search input">
                  ×
                </button>
              )}
            </div>

            {/* Sort Dropdown */}
            <div className="sort-dropdown">
              <label htmlFor="sort-select" className="sort-label">
                Sort:
              </label>
              <select id="sort-select" value={sortOrder} onChange={handleSortChange} className="sort-select">
                <option value="date-taken">Date Taken</option>
                <option value="date-added">Date Added</option>
                <option value="location">Location</option>
                <option value="random">Random</option>
              </select>
            </div>
          </div>

          {/* Suggestions Dropdown */}
          {showSuggestions && suggestions.length > 0 && (
            <div className="search-suggestions">
              {suggestions.map((suggestion) => (
                <div
                  key={`${suggestion.type}:${suggestion.value}`}
                  className="suggestion-item"
                  onClick={() => handleSearchSelect(suggestion)}
                >
                  <span className="suggestion-icon">{suggestion.type === 'tag' ? '🏷️' : '📍'}</span>
                  <span className="suggestion-label">{suggestion.label}</span>
                  <span className="suggestion-count">({suggestion.count})</span>
                </div>
              ))}
            </div>
          )}

          {selectedFilters.length > 0 && (
            <div className="search-results-info">
              Showing {sortedPhotos.length} of {photos.length} photos
            </div>
          )}
        </div>
      </div>

      {/* Gallery */}
      <div className="gallery-container">
        {loading ? (
          <div className="gallery-loading">Loading photos...</div>
        ) : (
          <div className="gallery-grid">
            {sortedPhotos.map((photo, index) => (
              <PhotoCard
                key={photo.id}
                photo={photo}
                index={index}
                isAdmin={!!user}
                onOpen={openLightbox}
                onEdit={handleEditClick}
                onDelete={handleDelete}
              />
            ))}
          </div>
        )}
      </div>

      {/* Login / Upload / Edit modals – loaded on demand */}
      {admin && (
        <Suspense fallback={null}>
          <AdminModals
            showLogin={showLogin}
            showUpload={showUpload}
            editingPhoto={editingPhoto}
            setEditingPhoto={setEditingPhoto}
            onCloseLogin={() => setShowLogin(false)}
            onCloseUpload={() => setShowUpload(false)}
            onPhotosChanged={refreshPhotos}
          />
        </Suspense>
      )}

      {/* Lightbox */}
      {currentPhoto && (
        <div
          className="modal-overlay lightbox"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onWheel={handleWheel} // captures MacBook trackpad swipes
        >
          <button className="lightbox-close" onClick={closeLightbox}>
            ×
          </button>
          <button className="lightbox-nav prev" onClick={prevPhoto}>
            ‹
          </button>
          <button className="lightbox-nav next" onClick={nextPhoto}>
            ›
          </button>

          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            {/* Blurred base – the grid thumbnail is usually already cached */}
            <img
              src={getThumbUrl(currentPhoto.cloudinary_url, 800)}
              className="lightbox-image-placeholder"
              alt=""
            />

            {/* Full image – appears over the placeholder once loaded */}
            <img
              key={currentPhoto.id}
              src={getFullUrl(currentPhoto.cloudinary_url)}
              className="lightbox-image"
              onLoad={() => setLoadedId(currentPhoto.id)}
              style={{ opacity: imageLoaded ? 1 : 0 }}
              alt={currentPhoto.title || 'Portfolio photo'}
            />

            {/* Only show info when image is loaded */}
            {imageLoaded && (
              <div className="lightbox-info">
                {currentPhoto.description && <p className="lightbox-description">{currentPhoto.description}</p>}
                {currentPhoto.location && <p className="lightbox-location">📍 {currentPhoto.location}</p>}
                {currentPhoto.tags.length > 0 && (
                  <div className="lightbox-tags">
                    {currentPhoto.tags.map((tag) => (
                      <span key={tag.id} className="lightbox-tag">
                        {capitalize(tag.name)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <footer>
        &copy; {year} <a href="mailto:stff1@hotmail.com">stff1@hotmail.com</a>
      </footer>
    </div>
  );
};

export default PhotoPortfolio;
