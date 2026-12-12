'use client';

import React, { useEffect, useState } from 'react';
import { useApp } from '@/context/AppContext';
import { formatINR } from '@/data/products';
import { ProductArt } from './ProductArt';

export function QuickViewModal() {
  const { quickViewProduct, closeQuickView, addToCart, openCart } = useApp();
  const [selectedColorIdx, setSelectedColorIdx] = useState(0);

  useEffect(() => {
    setSelectedColorIdx(0);
  }, [quickViewProduct?.id]);

  useEffect(() => {
    if (!quickViewProduct) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeQuickView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [quickViewProduct, closeQuickView]);

  if (!quickViewProduct) return null;

  const p = quickViewProduct;
  const colors = Array.isArray(p.colors) && p.colors.length > 0 ? p.colors : [];
  const activeColor = colors[selectedColorIdx] ?? colors[0];
  const activeProductId = activeColor?.variantId ?? p.id;
  const activePrice =
    typeof activeColor?.price === 'number' && activeColor.price > 0 ? activeColor.price : p.p;
  const activeOriginalPrice =
    typeof activeColor?.originalPrice === 'number' ? activeColor.originalPrice : p.o;
  const activeImage =
    activeColor?.images && activeColor.images.length > 0 ? activeColor.images[0] : p.image;
  const activeStockCount =
    activeColor?.stockCount !== undefined ? activeColor.stockCount : p.stockCount;
  const isOutOfStock =
    activeColor?.inStock !== undefined
      ? !activeColor.inStock
      : p.isCustomProduct === true && p.inStock === false;

  const displayProduct = activeImage && activeImage !== p.image ? { ...p, image: activeImage } : p;

  const handleAdd = () => {
    if (isOutOfStock) return;
    addToCart(activeProductId, 1);
    closeQuickView();
    openCart();
  };

  return (
    <>
      <div className="scrim on" onClick={closeQuickView} />
      <div className="qvm on" id="qvm" role="dialog" aria-modal="true" onClick={(e) => {
        if (e.target === e.currentTarget) closeQuickView();
      }}>
        <div className="qvc">
          <button className="xb qvx" id="qx" onClick={closeQuickView} aria-label="Close">
            <svg viewBox="0 0 24 24">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <div className="qvi" id="qi">
            <ProductArt
              product={displayProduct}
              style={{
                width: '80%',
                maxHeight: '80%',
                filter: activeColor?.filter && activeColor.filter !== 'none' ? activeColor.filter : undefined,
              }}
            />
          </div>
          <div className="qvb">
            <span className="cd" id="qc">
              {`CX-${String(activeProductId).padStart(2, '0')} / ${p.c} / ${p.s}`}
            </span>
            <h3 id="qn">{p.n}</h3>
            <span className="pz" id="qp">
              {formatINR(activePrice)}{' '}
              {activeOriginalPrice && activeOriginalPrice > activePrice ? (
                <s style={{ color: 'var(--mute)', fontSize: '15px', fontWeight: 500 }}>
                  {formatINR(activeOriginalPrice)}
                </s>
              ) : null}
            </span>
            {colors.length > 0 ? (
              <div style={{ marginTop: '10px', marginBottom: '6px' }}>
                <div style={{ fontSize: '12px', color: 'var(--mute)', marginBottom: '6px' }}>
                  Colour: <strong style={{ color: 'var(--ink)' }}>{activeColor?.name}</strong>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {colors.map((c, idx) => (
                    <button
                      key={`${c.name}-${idx}`}
                      type="button"
                      aria-label={`Select colour ${c.name}`}
                      onClick={() => setSelectedColorIdx(idx)}
                      style={{
                        width: '24px',
                        height: '24px',
                        borderRadius: '999px',
                        background: c.hex,
                        border: idx === selectedColorIdx ? '2px solid var(--ink)' : '1px solid rgba(0,0,0,0.2)',
                        boxShadow: idx === selectedColorIdx ? '0 0 0 2px #fff inset' : 'none',
                        cursor: 'pointer',
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : null}
            {p.isCustomProduct && typeof activeStockCount === 'number' && (activeStockCount <= 0 || activeStockCount <= 5) ? (
              <p
                style={{
                  fontSize: '12px',
                  fontWeight: 700,
                  marginTop: '4px',
                  color: activeStockCount <= 0 ? '#dc2626' : '#d97706',
                }}
              >
                {activeStockCount <= 0 ? 'Out of Stock' : `Only ${activeStockCount} left in stock`}
              </p>
            ) : null}
            <p id="qd">{p.d}</p>
            <ul id="qs">
              {p.sp.map(([key, val], idx) => (
                <li key={idx}>
                  <span>{key}</span>
                  <span>{val}</span>
                </li>
              ))}
            </ul>
            <button
              className="btn"
              id="qa"
              disabled={isOutOfStock}
              style={isOutOfStock ? { opacity: 0.55, cursor: 'not-allowed' } : undefined}
              onClick={handleAdd}
            >
              {isOutOfStock ? 'Out of stock' : 'Add to cart'}
              {!isOutOfStock ? (
                <svg viewBox="0 0 24 24">
                  <path d="M4 12h16M13 5l7 7-7 7" />
                </svg>
              ) : null}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
