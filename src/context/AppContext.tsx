'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { resolveStorefrontProductById, type Product } from '@/data/products';
import type { StorefrontCategory } from '@/lib/storefront/types';
import { loadCatalogProducts } from '@/lib/storefront/catalog-client';
import {
  loadActiveVehicles,
  type ActiveInventoryVehicle,
} from '@/lib/storefront/vehicle-client';
import { getEffectiveWholesaleUnitPrice, calculateItemPriceWithOfferLimit } from '@/lib/storefront/wholesale-pricing';
import { getWholesaleQtyRules, snapWholesaleQty } from '@/lib/storefront/wholesale-qty';
import { supabase } from '@/lib/supabase/client';
import type {
  CustomerAddress,
  CustomerOrderHistoryRecord,
  SavedPaymentMethod,
  CommunicationPreferences,
  GstBillingInfo,
} from '@/types/customer';
import {
  DEFAULT_CUSTOMER_ADDRESSES,
  DEFAULT_SAVED_PAYMENTS,
  DEFAULT_COMMUNICATION_PREFS,
  DEFAULT_GST_INFO,
} from '@/data/customer-defaults';
import type { StorefrontCoupon } from '@/lib/storefront/coupons';
import { formatUserFriendlyB2BError } from '@/lib/format-b2b-error';

export type CatalogStatus = 'loading' | 'ready' | 'empty' | 'error';

export interface User {
  id?: string;
  name: string;
  email?: string;
  phone?: string;
  avatarUrl?: string;
  joinedDate?: string;
  tier?: string;
  rewardPoints?: number;
}

export interface Vehicle {
  b: string; // brand
  m: string; // model
  y: string; // year
  f: string; // fuel
}

export interface GarageVehicle {
  id: string;
  b: string; // brand
  m: string; // model
  y: string; // year
  f: string; // fuel
  nickname?: string;
  isDefault?: boolean;
}

export interface B2BProfile {
  status: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'INQUIRY';
  businessName?: string;
  tradeName?: string;
  gstin?: string;
  pan?: string;
  businessType?: string;
  businessAddress?: string;
  city?: string;
  state?: string;
  pincode?: string;
  expectedMonthlyVolume?: string;
  wholesaleTier?: 'tier1' | 'tier2';
  rejectionReason?: string;
  inquiryMessage?: string;
  appliedAt?: string;
  reviewedAt?: string;
  referenceNumber?: string;
  b2bDocuments?: any[];
}

export interface SupportModalOptions {
  category?: string;
  initialMessage?: string;
  businessName?: string;
}

export const DEFAULT_GARAGE_VEHICLES: GarageVehicle[] = [];

interface AppContextType {
  products: Product[];
  categories: StorefrontCategory[];
  flatCategories: StorefrontCategory[];
  mainNavCategoryIds: string[];
  storeSettings: Record<string, any> | null;
  storefrontConfig: any | null;
  isPreviewMode: boolean;
  setLivePreviewConfig: (config: any) => void;
  catalogStatus: CatalogStatus;
  catalogError: string | null;
  retryCatalog: () => void;
  user: User | null;
  authLoading: boolean;
  car: Vehicle | null;
  garageVehicles: GarageVehicle[];
  availableVehicles: Record<string, string[]>;
  vehicleBrands: string[];
  inventoryVehicles: ActiveInventoryVehicle[];
  inventoryModels: string[];
  getModelsForBrand: (brand: string) => string[];
  cart: Record<number, number>;
  cartCount: number;
  cartSubtotal: number;
  fav: number[];
  isCartOpen: boolean;
  isMobileMenuOpen: boolean;
  quickViewProduct: Product | null;
  toastMessage: string | null;
  isSupportModalOpen: boolean;
  supportModalOptions: SupportModalOptions | null;
  openSupportModal: (options?: SupportModalOptions) => void;
  closeSupportModal: () => void;
  addresses: CustomerAddress[];
  orders: CustomerOrderHistoryRecord[];
  savedPayments: SavedPaymentMethod[];
  communicationPrefs: CommunicationPreferences;
  gstBilling: GstBillingInfo;
  login: (name?: string) => void;
  loginWithEmail: (email: string, password: string) => Promise<{ error: string | null }>;
  signUpWithEmail: (email: string, password: string, fullName?: string) => Promise<{ error: string | null; requiresEmailConfirmation?: boolean }>;
  signInWithGoogle: (redirectTarget?: string) => Promise<{ error: string | null }>;
  logout: () => Promise<void>;
  updateUserProfile: (profile: Partial<User>) => Promise<void>;
  addAddress: (addr: Omit<CustomerAddress, 'id'>) => void;
  updateAddress: (id: string, addr: Partial<CustomerAddress>) => void;
  deleteAddress: (id: string) => void;
  setPrimaryAddress: (id: string) => void;
  saveOrderToHistory: (order: CustomerOrderHistoryRecord) => void;
  cancelOrder: (orderNumber: string, reason?: string) => Promise<{ success: boolean; error?: string }>;
  addSavedPayment: (pm: Omit<SavedPaymentMethod, 'id'>) => void;
  deleteSavedPayment: (id: string) => void;
  setDefaultPayment: (id: string) => void;
  updateCommunicationPrefs: (prefs: Partial<CommunicationPreferences>) => void;
  updateGstBilling: (info: Partial<GstBillingInfo>) => void;
  setVehicle: (v: Vehicle) => void;
  clearActiveVehicle: () => Promise<void>;
  addGarageVehicle: (v: Omit<GarageVehicle, 'id'>) => Promise<GarageVehicle>;
  updateGarageVehicle: (v: GarageVehicle) => Promise<void>;
  deleteGarageVehicle: (id: string) => Promise<void>;
  addToCart: (productId: number, qty?: number) => void;
  updateCartQty: (productId: number, delta: number) => void;
  removeFromCart: (productId: number) => void;
  clearCart: () => void;
  toggleFav: (productId: number) => void;
  isFav: (productId: number) => boolean;
  openCart: () => void;
  closeCart: () => void;
  openMobileMenu: () => void;
  closeMobileMenu: () => void;
  openQuickView: (p: Product) => void;
  closeQuickView: () => void;
  showToast: (msg: string) => void;
  isVerifiedBuyer: boolean;
  totalProductsBought: number;
  b2bProfile: B2BProfile | null;
  isWholesaleApproved: boolean;
  isWholesalePending: boolean;
  isWholesaleInquiry: boolean;
  isWholesaleRejected: boolean;
  applyForWholesale: (data: any) => Promise<{ success: boolean; error?: string }>;
  updateB2bProfile: (updates: Partial<B2BProfile> & { name?: string; phone?: string }) => Promise<{ success: boolean; error?: string }>;
  refreshCustomerProfile: () => Promise<void>;
  coupons: StorefrontCoupon[];
  refreshCoupons: () => Promise<void>;
  workspaceMode: 'retail' | 'wholesale';
  setWorkspaceMode: (mode: 'retail' | 'wholesale') => void;
  wholesaleBasket: Record<number, number>;
  wholesaleBasketCount: number;
  wholesaleBasketSkuCount: number;
  wholesaleBasketSubtotal: number;
  addToWholesaleBasket: (productId: number, qty?: number) => void;
  updateWholesaleBasketQty: (productId: number, qty: number) => void;
  removeFromWholesaleBasket: (productId: number) => void;
  clearWholesaleBasket: () => void;
  getAuthHeaders: () => Promise<Record<string, string>>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<StorefrontCategory[]>([]);
  const [flatCategories, setFlatCategories] = useState<StorefrontCategory[]>([]);
  const [mainNavCategoryIds, setMainNavCategoryIds] = useState<string[]>([]);
  const [storeSettings, setStoreSettings] = useState<Record<string, any> | null>(null);
  const [livePreviewConfig, setLivePreviewConfig] = useState<any | null>(null);
  const [isPreviewMode, setIsPreviewMode] = useState<boolean>(false);
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>('loading');
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [car, setCar] = useState<Vehicle | null>(null);
  const [cart, setCart] = useState<Record<number, number>>({});
  const [fav, setFav] = useState<number[]>([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [quickViewProduct, setQuickViewProduct] = useState<Product | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isSupportModalOpen, setIsSupportModalOpen] = useState(false);
  const [supportModalOptions, setSupportModalOptions] = useState<SupportModalOptions | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);

  // Customer detailed state
  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [orders, setOrders] = useState<CustomerOrderHistoryRecord[]>([]);
  const [savedPayments, setSavedPayments] = useState<SavedPaymentMethod[]>(DEFAULT_SAVED_PAYMENTS);
  const [communicationPrefs, setCommunicationPrefs] = useState<CommunicationPreferences>(DEFAULT_COMMUNICATION_PREFS);
  const [gstBilling, setGstBilling] = useState<GstBillingInfo>(DEFAULT_GST_INFO);
  const [garageVehicles, setGarageVehicles] = useState<GarageVehicle[]>(DEFAULT_GARAGE_VEHICLES);
  const [availableVehicles, setAvailableVehicles] = useState<Record<string, string[]>>({});
  const [vehicleBrands, setVehicleBrands] = useState<string[]>([]);
  const [inventoryVehicles, setInventoryVehicles] = useState<ActiveInventoryVehicle[]>([]);
  const [inventoryModels, setInventoryModels] = useState<string[]>([]);
  const [b2bProfile, setB2bProfile] = useState<B2BProfile | null>(null);
  const [workspaceMode, setWorkspaceModeState] = useState<'retail' | 'wholesale'>('retail');
  const [wholesaleBasket, setWholesaleBasket] = useState<Record<number, number>>({});

  useEffect(() => {
    try {
      const savedMode = localStorage.getItem('cx_workspace_mode');
      if (savedMode === 'wholesale' || savedMode === 'retail') {
        setWorkspaceModeState(savedMode);
      }
      const savedBasket = localStorage.getItem('cx_wholesale_basket');
      if (savedBasket) {
        setWholesaleBasket(JSON.parse(savedBasket));
      }
      const savedB2b = localStorage.getItem('cx_b2b_profile');
      if (savedB2b) {
        setB2bProfile(JSON.parse(savedB2b));
      }
    } catch {}
  }, []);

  // Live Storefront Preview Bridge (postMessage listener for Veda Studio)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const isIframe = window.self !== window.top;
    const urlParams = new URLSearchParams(window.location.search);
    const hasPreviewParam = urlParams.get('carxen_preview') === 'true';

    if (!isIframe && !hasPreviewParam) return;

    setIsPreviewMode(true);

    const handleMessage = (event: MessageEvent) => {
      if (!event.data || typeof event.data !== 'object') return;
      if (
        event.data.type === 'CARXEN_STOREFRONT_CONFIG_UPDATE' &&
        event.data.config
      ) {
        setLivePreviewConfig(event.data.config);
      }
    };

    window.addEventListener('message', handleMessage);

    // Notify parent window (Veda Studio) that preview iframe is mounted & ready
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'CARXEN_PREVIEW_READY' }, '*');
    }

    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, []);

  // Load active vehicle makes and models from VEDA / Storefront endpoint
  useEffect(() => {
    const controller = new AbortController();
    loadActiveVehicles(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data && Array.isArray(data.brands) && data.brands.length > 0) {
          setVehicleBrands(data.brands);
          setAvailableVehicles(data.modelsByBrand);
          setInventoryVehicles(data.inventoryVehicles);
          setInventoryModels(data.inventoryModels);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const getModelsForBrand = useCallback(
    (brand: string): string[] => {
      if (!brand) return [];
      const trimmed = brand.trim();
      return availableVehicles[trimmed] || [];
    },
    [availableVehicles],
  );

  const isWholesaleApproved = b2bProfile?.status === 'APPROVED';
  const isWholesalePending = b2bProfile?.status === 'PENDING';
  const isWholesaleInquiry = b2bProfile?.status === 'INQUIRY';
  const isWholesaleRejected = b2bProfile?.status === 'REJECTED';

  const [coupons, setCoupons] = useState<StorefrontCoupon[]>([]);

  const refreshCoupons = useCallback(async () => {
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token || localStorage.getItem('cx_auth_token');
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }
      } catch {}

      const res = await fetch('/api/storefront/coupons', {
        headers,
        credentials: 'include',
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.coupons)) {
          setCoupons(data.coupons);
        }
      }
    } catch (err) {
      console.error('Failed to load storefront coupons:', err);
    }
  }, []);

  useEffect(() => {
    void refreshCoupons();
  }, [refreshCoupons, user?.id, isWholesaleApproved]);

  const hasLoadedCatalogRef = useRef(false);
  const lastWholesaleModeRef = useRef(false);

  const requestCatalog = useCallback(async (signal?: AbortSignal, options?: { silent?: boolean }) => {
    if (!options?.silent || !hasLoadedCatalogRef.current) {
      setCatalogStatus('loading');
    }
    setCatalogError(null);

    try {
      const customHeaders: Record<string, string> = {};
      try {
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token) {
          customHeaders['Authorization'] = `Bearer ${data.session.access_token}`;
        }
      } catch {}
      try {
        if (typeof window !== 'undefined') {
          const directToken = localStorage.getItem('cx_auth_token');
          if (directToken && !customHeaders['Authorization']) {
            customHeaders['Authorization'] = `Bearer ${directToken}`;
          }

        }
      } catch {}

      const response = await loadCatalogProducts(signal, customHeaders);
      if (signal?.aborted) return;

      hasLoadedCatalogRef.current = true;
      setProducts(response.products);
      setCategories(Array.isArray(response.categories) ? response.categories : []);
      setFlatCategories(Array.isArray(response.flatCategories) ? response.flatCategories : []);
      setMainNavCategoryIds(Array.isArray(response.mainNavCategoryIds) ? response.mainNavCategoryIds : []);
      if (response.store && (response.store as any).settings) {
        setStoreSettings((response.store as any).settings);
      }
      setCatalogStatus(response.products.length > 0 ? 'ready' : 'empty');
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) return;

      if (!options?.silent || !hasLoadedCatalogRef.current) {
        setProducts([]);
        setCategories([]);
        setFlatCategories([]);
        setMainNavCategoryIds([]);
        setCatalogStatus('error');
        setCatalogError(error instanceof Error ? error.message : 'The storefront catalog could not be loaded from the server.');
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void requestCatalog(controller.signal);
    return () => controller.abort();
  }, [requestCatalog]);

  // Re-fetch catalog silently only when approved wholesale status actually changes
  useEffect(() => {
    const isApprovedWholesale = b2bProfile?.status === 'APPROVED';
    if (isApprovedWholesale !== lastWholesaleModeRef.current) {
      lastWholesaleModeRef.current = isApprovedWholesale;
      void requestCatalog(undefined, { silent: true });
    }
  }, [b2bProfile?.status, requestCatalog]);

  const retryCatalog = useCallback(() => {
    void requestCatalog();
  }, [requestCatalog]);

  // Helper to construct user with local overrides
  const constructUserFromSession = (u: any): User => {
    let localProfile: Partial<User> = {};
    try {
      const cached = localStorage.getItem('cx_user_profile');
      if (cached) localProfile = JSON.parse(cached);
    } catch {}

    const fullName =
      localProfile.name ||
      u.user_metadata?.full_name ||
      u.user_metadata?.name ||
      u.email?.split('@')[0] ||
      'Driver';

    return {
      id: u.id,
      name: fullName,
      email: u.email,
      phone: localProfile.phone || u.user_metadata?.phone || u.phone || '',
      avatarUrl: localProfile.avatarUrl || u.user_metadata?.avatar_url || '',
      joinedDate: localProfile.joinedDate || (u.created_at ? new Date(u.created_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : 'Oct 2024'),
      tier: localProfile.tier && localProfile.tier !== 'Apex Gold Member' ? localProfile.tier : undefined,
      rewardPoints: localProfile.rewardPoints ?? 250,
    };
  };

  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) {
        headers['Authorization'] = `Bearer ${data.session.access_token}`;
      }
    } catch {}

    if (!headers['Authorization'] && typeof window !== 'undefined') {
      try {
        const directToken = localStorage.getItem('cx_auth_token');
        if (directToken) {
          headers['Authorization'] = `Bearer ${directToken}`;
        }
      } catch {}
    }



    return headers;
  }, [user?.id, user?.email]);

  const fetchCustomerBackendProfile = async (sessionToken?: string, u?: any) => {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      let activeToken = sessionToken;
      if (!activeToken && typeof window !== 'undefined') {
        try {
          activeToken = localStorage.getItem('cx_auth_token') || undefined;
        } catch {}
      }
      if (activeToken) {
        headers['Authorization'] = `Bearer ${activeToken}`;
      }


      const res = await fetch('/api/storefront/customer/profile', {
        headers,
        cache: 'no-store',
      });

      if (res.ok) {
        const data = await res.json();
        if (data.profile) {
          setUser((prev) => ({
            id: data.profile.authUserId || data.profile.id,
            name: data.profile.name || prev?.name || 'Driver',
            email: data.profile.email || prev?.email || '',
            phone: data.profile.phone || prev?.phone || '',
            avatarUrl: data.profile.avatarUrl ?? prev?.avatarUrl ?? '',
            joinedDate: data.profile.joinedDate || prev?.joinedDate || 'Oct 2024',
            tier: (data.profile.tier && data.profile.tier !== 'Apex Gold Member') ? data.profile.tier : (prev?.tier && prev.tier !== 'Apex Gold Member' ? prev.tier : undefined),
            rewardPoints: data.profile.rewardPoints ?? prev?.rewardPoints ?? 250,
          }));

          if (data.profile.communicationPrefs) {
            setCommunicationPrefs(data.profile.communicationPrefs);
          }
          if (data.profile.gstBilling) {
            setGstBilling(data.profile.gstBilling);
          }
          if (Array.isArray(data.profile.savedPayments)) {
            setSavedPayments(data.profile.savedPayments);
          }
          if (Array.isArray(data.profile.garageVehicles)) {
            setGarageVehicles(data.profile.garageVehicles);
          }
          if (data.profile.activeVehicle) {
            setCar(data.profile.activeVehicle);
          }

          if (data.profile.b2bStatus) {
            const nextB2b: B2BProfile = {
              status: data.profile.b2bStatus,
              businessName: data.profile.businessName || undefined,
              tradeName: data.profile.tradeName || undefined,
              gstin: data.profile.gstin || undefined,
              pan: data.profile.pan || undefined,
              businessType: data.profile.businessType || undefined,
              businessAddress: data.profile.businessAddress || undefined,
              city: data.profile.city || undefined,
              state: data.profile.state || undefined,
              pincode: data.profile.pincode || undefined,
              expectedMonthlyVolume: data.profile.expectedMonthlyVolume || undefined,
              wholesaleTier: data.profile.wholesaleTier || 'tier1',
              rejectionReason: data.profile.b2bRejectionReason || undefined,
              inquiryMessage: data.profile.b2bInquiryMessage || data.profile.b2bRejectionReason || undefined,
              appliedAt: data.profile.b2bAppliedAt || undefined,
              reviewedAt: data.profile.b2bReviewedAt || undefined,
              referenceNumber: data.profile.referenceNumber || undefined,
              b2bDocuments: Array.isArray(data.profile.b2bDocuments) ? data.profile.b2bDocuments : undefined,
            };
            setB2bProfile(nextB2b);
            try {
              localStorage.setItem('cx_b2b_profile', JSON.stringify(nextB2b));
            } catch {}
          }
        }

        if (Array.isArray(data.addresses)) {
          setAddresses(data.addresses);
        }

        if (Array.isArray(data.orders)) {
          setOrders(data.orders);
        }
      }
    } catch (err) {
      console.warn('Could not load backend customer profile:', err);
    }
  };

  // Supabase Auth Listener
  useEffect(() => {
    let mounted = true;

    const initAuth = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error) {
          console.warn('Supabase getSession warning:', error.message);
        }
        if (mounted) {
          if (data?.session?.user) {
            setUser(constructUserFromSession(data.session.user));
            void fetchCustomerBackendProfile(data.session.access_token, data.session.user);
          } else {
            // Check for locally persisted direct-DB session (requires an active auth token)
            try {
              const cachedProfile = localStorage.getItem('cx_user_profile');
              const cachedToken = localStorage.getItem('cx_auth_token');

              if (cachedToken && cachedProfile) {
                const parsed = JSON.parse(cachedProfile);
                setUser(parsed);
                void fetchCustomerBackendProfile(cachedToken, parsed);
              } else {
                if (cachedProfile && !cachedToken) {
                  localStorage.removeItem('cx_user_profile');
                }
                setUser(null);
              }
            } catch {
              setUser(null);
            }
          }
          setAuthLoading(false);
        }
      } catch (err) {
        console.error('Auth initialization error:', err);
        if (mounted) {
          try {
            const cachedProfile = localStorage.getItem('cx_user_profile');
            const cachedToken = localStorage.getItem('cx_auth_token');
            if (cachedToken && cachedProfile) {
              const parsed = JSON.parse(cachedProfile);
              setUser(parsed);
              void fetchCustomerBackendProfile(cachedToken, parsed);
            } else {
              if (cachedProfile && !cachedToken) {
                localStorage.removeItem('cx_user_profile');
              }
              setUser(null);
            }
          } catch {
            setUser(null);
          }
          setAuthLoading(false);
        }
      }
    };

    void initAuth();

    const { data: authListener } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (session?.user) {
          setUser(constructUserFromSession(session.user));
          void fetchCustomerBackendProfile(session.access_token, session.user);
        } else if (event === 'SIGNED_OUT') {
          // Do not log out if user is signed in with a direct DB session token
          let hasDirectSession = false;
          try {
            hasDirectSession = Boolean(localStorage.getItem('cx_auth_token'));
          } catch {}

          if (!hasDirectSession) {
            setUser(null);
            setOrders([]);
            setAddresses([]);
            setB2bProfile(null);
            setWholesaleBasket({});
            setCar(null);
            setGarageVehicles([]);
            setSavedPayments([]);
            setGstBilling(DEFAULT_GST_INFO);
            try {
              localStorage.removeItem('cx_demo_user');
              localStorage.removeItem('cx_user');
              localStorage.removeItem('cx_order_history');
              localStorage.removeItem('cx_addresses');
              localStorage.removeItem('cx_user_profile');
              localStorage.removeItem('cx_auth_token');
              localStorage.removeItem('cx_b2b_profile');
              localStorage.removeItem('cx_wholesale_basket');
              localStorage.removeItem('cx_car');
              localStorage.removeItem('cx_garage_vehicles');
              localStorage.removeItem('cx_saved_payments');
              localStorage.removeItem('cx_gst_billing');
              localStorage.removeItem('cx_communication_prefs');
            } catch {}
          }
        }
        setAuthLoading(false);
      }
    );

    return () => {
      mounted = false;
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  // Initialize browser-local preferences and customer data
  useEffect(() => {
    try {
      const savedCar = localStorage.getItem('cx_car');
      if (savedCar) setCar(JSON.parse(savedCar));

      const savedCart = localStorage.getItem('cx_cart');
      if (savedCart) setCart(JSON.parse(savedCart));

      const savedFav = localStorage.getItem('cx_fav');
      if (savedFav) setFav(JSON.parse(savedFav));

      const savedAddresses = localStorage.getItem('cx_addresses');
      if (savedAddresses) {
        const parsed = JSON.parse(savedAddresses);
        if (Array.isArray(parsed) && parsed.length > 0) setAddresses(parsed);
      }

      const savedPm = localStorage.getItem('cx_saved_payments');
      if (savedPm) {
        const parsed = JSON.parse(savedPm);
        if (Array.isArray(parsed) && parsed.length > 0) setSavedPayments(parsed);
      }

      const savedPrefs = localStorage.getItem('cx_communication_prefs');
      if (savedPrefs) setCommunicationPrefs(JSON.parse(savedPrefs));

      const savedGst = localStorage.getItem('cx_gst_billing');
      if (savedGst) setGstBilling(JSON.parse(savedGst));

      const savedGarage = localStorage.getItem('cx_garage_vehicles');
      if (savedGarage) {
        const parsed = JSON.parse(savedGarage);
        if (Array.isArray(parsed)) setGarageVehicles(parsed);
      }
    } catch (e) {
      console.error('Storage access error', e);
    }
    setIsLoaded(true);
  }, []);

  // Persist preferences
  useEffect(() => {
    if (!isLoaded) return;
    try {
      if (user) localStorage.setItem('cx_user_profile', JSON.stringify(user));
      else localStorage.removeItem('cx_user_profile');
    } catch (e) {}
  }, [user, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      if (car) localStorage.setItem('cx_car', JSON.stringify(car));
      else localStorage.removeItem('cx_car');
    } catch (e) {}
  }, [car, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('cx_cart', JSON.stringify(cart));
    } catch (e) {}
  }, [cart, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('cx_fav', JSON.stringify(fav));
    } catch (e) {}
  }, [fav, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('cx_addresses', JSON.stringify(addresses));
    } catch (e) {}
  }, [addresses, isLoaded]);

  // Orders are strictly server-authoritative; ensure legacy client cache is purged
  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.removeItem('cx_order_history');
    } catch (e) {}
  }, [isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('cx_saved_payments', JSON.stringify(savedPayments));
    } catch (e) {}
  }, [savedPayments, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('cx_communication_prefs', JSON.stringify(communicationPrefs));
    } catch (e) {}
  }, [communicationPrefs, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('cx_gst_billing', JSON.stringify(gstBilling));
    } catch (e) {}
  }, [gstBilling, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    try {
      localStorage.setItem('cx_garage_vehicles', JSON.stringify(garageVehicles));
    } catch (e) {}
  }, [garageVehicles, isLoaded]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
  };

  useEffect(() => {
    if (toastMessage) {
      const timer = setTimeout(() => {
        setToastMessage(null);
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [toastMessage]);

  const login = () => {
    showToast('Please sign in with your email and password.');
  };

  const loginWithEmail = async (email: string, password: string) => {
    try {
      // 1. Try Supabase Client
      try {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (!error && data?.user) {
          const constructed = constructUserFromSession(data.user);
          setUser(constructed);
          setOrders([]);
          setAddresses([]);
          setB2bProfile(null);
          void fetchCustomerBackendProfile(data.session?.access_token, data.user);
          showToast(`Welcome back, ${constructed.name}!`);
          return { error: null };
        }
      } catch {}

      // 2. Direct Database Login via /api/auth/login
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const result = await resp.json();
      if (!resp.ok) {
        return { error: result.error || 'Login failed' };
      }
      if (result.user) {
        const constructed = {
          id: result.user.id,
          name: result.user.name || result.user.fullName || 'Driver',
          email: result.user.email,
          phone: result.user.phone || '',
          avatarUrl: '',
        };
        setUser(constructed);
        setOrders([]);
        setAddresses([]);
        setB2bProfile(null);
        setWholesaleBasket({});
        try {
          localStorage.removeItem('cx_order_history');
          localStorage.removeItem('cx_addresses');
          localStorage.removeItem('cx_b2b_profile');
          localStorage.removeItem('cx_wholesale_basket');
          localStorage.setItem('cx_user_profile', JSON.stringify(constructed));
          if (result.token) {
            localStorage.setItem('cx_auth_token', result.token);
          }
        } catch {}
        void fetchCustomerBackendProfile(result.token, result.user);
        showToast(`Welcome back, ${constructed.name}!`);
        return { error: null };
      }
      return { error: 'Login failed' };
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Login failed' };
    }
  };

  const signUpWithEmail = async (
    email: string,
    password: string,
    fullName?: string
  ) => {
    try {
      try {
        localStorage.removeItem('cx_order_history');
        localStorage.removeItem('cx_addresses');
        localStorage.removeItem('cx_b2b_profile');
        localStorage.removeItem('cx_wholesale_basket');
        localStorage.removeItem('cx_user_profile');
        localStorage.removeItem('cx_auth_token');
      } catch {}
      setOrders([]);
      setAddresses([]);
      setB2bProfile(null);
      setWholesaleBasket({});

      const resp = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          password,
          fullName: fullName?.trim() || 'Driver',
        }),
      });

      const result = await resp.json();
      if (!resp.ok) {
        return { error: result.error || 'Account creation failed' };
      }

      // Automatically sign in the newly registered user
      return await loginWithEmail(email, password);
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'Sign up failed' };
    }
  };

  const signInWithGoogle = async (redirectTarget: string = '/account'): Promise<{ error: string | null }> => {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const target = redirectTarget.startsWith('/') && !redirectTarget.startsWith('//') ? redirectTarget : '/account';
      const callbackUrl = `${origin}/auth/callback?redirect=${encodeURIComponent(target)}`;

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: callbackUrl,
          queryParams: {
            access_type: 'offline',
            prompt: 'select_account',
          },
        },
      });

      if (error) {
        return { error: error.message };
      }

      return { error: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in could not be initiated.';
      return { error: msg };
    }
  };

  const logout = async () => {
    try {
      await supabase.auth.signOut();
    } catch (e) {
      console.warn('Supabase sign out error:', e);
    }
    setUser(null);
    setOrders([]);
    setAddresses([]);
    setB2bProfile(null);
    setWholesaleBasket({});
    setCar(null);
    setGarageVehicles([]);
    setSavedPayments([]);
    setGstBilling(DEFAULT_GST_INFO);
    try {
      localStorage.removeItem('cx_demo_user');
      localStorage.removeItem('cx_user');
      localStorage.removeItem('cx_order_history');
      localStorage.removeItem('cx_addresses');
      localStorage.removeItem('cx_user_profile');
      localStorage.removeItem('cx_auth_token');
      localStorage.removeItem('cx_custom_coupons');
      localStorage.removeItem('cx_b2b_profile');
      localStorage.removeItem('cx_wholesale_basket');
      localStorage.removeItem('cx_car');
      localStorage.removeItem('cx_garage_vehicles');
      localStorage.removeItem('cx_saved_payments');
      localStorage.removeItem('cx_gst_billing');
      localStorage.removeItem('cx_communication_prefs');
      document.cookie = 'cx_session=; path=/; max-age=0; SameSite=Lax';
      void fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    } catch (e) {}
    showToast('Signed out successfully');
  };

  const updateUserProfile = async (profileUpdates: Partial<User>) => {
    setUser((prev) => {
      const next = prev ? { ...prev, ...profileUpdates } : ({ name: 'Driver', ...profileUpdates } as User);
      try {
        localStorage.setItem('cx_user_profile', JSON.stringify(next));
      } catch {}
      return next;
    });

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify(profileUpdates),
      });
    } catch (err) {
      console.warn('Backend profile update error:', err);
    }

    if (user?.id) {
      try {
        await supabase.auth.updateUser({
          data: {
            full_name: profileUpdates.name ?? user.name,
            phone: profileUpdates.phone ?? user.phone,
            avatar_url: profileUpdates.avatarUrl ?? user.avatarUrl,
          },
        });
      } catch (err) {
        console.warn('Could not sync user profile with Supabase auth:', err);
      }
    }
    showToast('Profile updated successfully');
  };

  // Address CRUD
  const addAddress = async (addr: Omit<CustomerAddress, 'id'>) => {
    const tempId = `addr_${Date.now()}`;
    const newAddressObj: CustomerAddress = {
      id: tempId,
      ...addr,
      isPrimary: addr.isPrimary || addresses.length === 0,
    };

    setAddresses((prev) => {
      let updated = prev;
      if (addr.isPrimary || prev.length === 0) {
        updated = prev.map((a) => ({ ...a, isPrimary: false }));
      }
      return [newAddressObj, ...updated];
    });
    showToast('Address added to your account');

    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/storefront/customer/addresses', {
        method: 'POST',
        headers,
        body: JSON.stringify(addr),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.address?.id) {
          setAddresses((prev) =>
            prev.map((a) => (a.id === tempId ? data.address : a))
          );
        }
      }
    } catch (err) {
      console.warn('Backend address save error:', err);
    }
  };

  const updateAddress = async (id: string, updates: Partial<CustomerAddress>) => {
    setAddresses((prev) => {
      let updated = prev;
      if (updates.isPrimary) {
        updated = prev.map((a) => (a.id === id ? { ...a, ...updates } : { ...a, isPrimary: false }));
      } else {
        updated = prev.map((a) => (a.id === id ? { ...a, ...updates } : a));
      }
      return updated;
    });
    showToast('Address updated');

    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/storefront/customer/addresses/${id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(updates),
      });
    } catch (err) {
      console.warn('Backend address update error:', err);
    }
  };

  const deleteAddress = async (id: string) => {
    setAddresses((prev) => {
      const target = prev.find((a) => a.id === id);
      const remaining = prev.filter((a) => a.id !== id);
      if (target?.isPrimary && remaining.length > 0) {
        remaining[0].isPrimary = true;
      }
      return remaining;
    });
    showToast('Address removed');

    try {
      const headers = await getAuthHeaders();
      const res = await fetch(`/api/storefront/customer/addresses/${id}`, {
        method: 'DELETE',
        headers,
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.addresses)) {
          setAddresses(data.addresses);
        }
      }
    } catch (err) {
      console.warn('Backend address delete error:', err);
    }
  };

  const setPrimaryAddress = async (id: string) => {
    setAddresses((prev) =>
      prev.map((a) => ({
        ...a,
        isPrimary: a.id === id,
      }))
    );
    showToast('Primary delivery address updated');

    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/storefront/customer/addresses/${id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ isPrimary: true }),
      });
    } catch (err) {
      console.warn('Backend primary address update error:', err);
    }
  };

  // Orders
  const saveOrderToHistory = (order: CustomerOrderHistoryRecord) => {
    setOrders((prev) => {
      return [order, ...prev.filter((o) => o.orderNumber !== order.orderNumber)];
    });
  };

  const cancelOrder = async (orderNumber: string, reason?: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/storefront/orders/cancel', {
        method: 'POST',
        headers,
        body: JSON.stringify({ orderNumber, reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errorMsg = data.error || 'Failed to cancel order.';
        showToast(errorMsg);
        return { success: false, error: errorMsg };
      }

      setOrders((prev) => {
        return prev.map((o) =>
          o.orderNumber === orderNumber || o.id === orderNumber
            ? { ...o, status: 'CANCELLED' as const, statusMessage: 'Order cancelled within 6h relief period' }
            : o
        );
      });

      showToast(`Order #${orderNumber} cancelled successfully.`);
      return { success: true };
    } catch (err: any) {
      const errorMsg = err?.message || 'Network error cancelling order.';
      showToast(errorMsg);
      return { success: false, error: errorMsg };
    }
  };

  // Saved Payment Methods CRUD
  const addSavedPayment = async (pm: Omit<SavedPaymentMethod, 'id'>) => {
    const newId = `pm_${Date.now()}`;
    let nextList: SavedPaymentMethod[] = [];
    setSavedPayments((prev) => {
      let updated = prev;
      if (pm.isDefault || prev.length === 0) {
        updated = prev.map((p) => ({ ...p, isDefault: false }));
      }
      nextList = [{ id: newId, ...pm, isDefault: pm.isDefault || prev.length === 0 }, ...updated];
      return nextList;
    });
    showToast('Payment method saved');

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ savedPayments: nextList }),
      });
    } catch (err) {
      console.warn('Backend saved payments sync error:', err);
    }
  };

  const deleteSavedPayment = async (id: string) => {
    let nextList: SavedPaymentMethod[] = [];
    setSavedPayments((prev) => {
      const target = prev.find((p) => p.id === id);
      const remaining = prev.filter((p) => p.id !== id);
      if (target?.isDefault && remaining.length > 0) {
        remaining[0].isDefault = true;
      }
      nextList = remaining;
      return remaining;
    });
    showToast('Payment method removed');

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ savedPayments: nextList }),
      });
    } catch (err) {
      console.warn('Backend saved payments delete sync error:', err);
    }
  };

  const setDefaultPayment = async (id: string) => {
    let nextList: SavedPaymentMethod[] = [];
    setSavedPayments((prev) => {
      nextList = prev.map((p) => ({
        ...p,
        isDefault: p.id === id,
      }));
      return nextList;
    });
    showToast('Default payment method set');

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ savedPayments: nextList }),
      });
    } catch (err) {
      console.warn('Backend saved payments default sync error:', err);
    }
  };

  const updateCommunicationPrefs = async (prefs: Partial<CommunicationPreferences>) => {
    const updated = { ...communicationPrefs, ...prefs };
    setCommunicationPrefs(updated);
    showToast('Preferences updated');

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ communicationPrefs: updated }),
      });
    } catch (err) {
      console.warn('Backend communication prefs error:', err);
    }
  };

  const updateGstBilling = async (info: Partial<GstBillingInfo>) => {
    const updated = { ...gstBilling, ...info };
    setGstBilling(updated);
    showToast('GST billing preferences saved');

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ gstBilling: updated }),
      });
    } catch (err) {
      console.warn('Backend GST billing update error:', err);
    }
  };

  const setVehicle = async (v: Vehicle) => {
    setCar(v);
    if (typeof window !== 'undefined') {
      localStorage.setItem('cx_car', JSON.stringify(v));
    }
    showToast(`Garage set — ${v.y} ${v.b} ${v.m}`);

    // Ensure the vehicle exists in garageVehicles as well so it is visible and deletable
    const exists = garageVehicles.some(
      (item) => item.b?.toLowerCase() === v.b?.toLowerCase() && item.m?.toLowerCase() === v.m?.toLowerCase()
    );
    if (!exists) {
      const newVeh: GarageVehicle = {
        id: `veh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        b: v.b,
        m: v.m,
        y: v.y,
        f: v.f,
        isDefault: true,
      };
      setGarageVehicles((prev) => [newVeh, ...prev.map((item) => ({ ...item, isDefault: false }))]);
      try {
        const headers = await getAuthHeaders();
        await fetch('/api/storefront/customer/vehicles', {
          method: 'POST',
          headers,
          body: JSON.stringify(newVeh),
        });
      } catch (err) {
        // quiet
      }
    }

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ activeVehicle: v }),
      });
    } catch (err) {
      // quiet
    }
  };

  const clearActiveVehicle = async () => {
    setCar(null);
    if (typeof window !== 'undefined') {
      localStorage.removeItem('cx_car');
    }
    showToast('Active vehicle removed');

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/profile', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ activeVehicle: null }),
      });
    } catch (err) {
      console.warn('Backend clear active vehicle error:', err);
    }
  };

  const addGarageVehicle = async (v: Omit<GarageVehicle, 'id'>) => {
    const newVeh: GarageVehicle = {
      ...v,
      id: `veh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    };
    const updated = v.isDefault
      ? [...garageVehicles.map((item) => ({ ...item, isDefault: false })), newVeh]
      : [...garageVehicles, newVeh];

    setGarageVehicles(updated);
    if (newVeh.isDefault || !car) {
      setCar({ b: newVeh.b, m: newVeh.m, y: newVeh.y, f: newVeh.f });
    }
    showToast(`Added ${newVeh.y} ${newVeh.b} ${newVeh.m} to Garage`);

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/vehicles', {
        method: 'POST',
        headers,
        body: JSON.stringify(newVeh),
      });
    } catch (err) {
      console.warn('Backend vehicle save error:', err);
    }
    return newVeh;
  };

  const updateGarageVehicle = async (v: GarageVehicle) => {
    const updated = garageVehicles.map((item) => {
      if (item.id === v.id) return v;
      if (v.isDefault) return { ...item, isDefault: false };
      return item;
    });
    setGarageVehicles(updated);

    if (v.isDefault || (car && car.m === v.m)) {
      setCar({ b: v.b, m: v.m, y: v.y, f: v.f });
    }
    showToast(`Updated ${v.y} ${v.b} ${v.m}`);

    try {
      const headers = await getAuthHeaders();
      await fetch('/api/storefront/customer/vehicles', {
        method: 'PUT',
        headers,
        body: JSON.stringify(v),
      });
    } catch (err) {
      console.warn('Backend vehicle update error:', err);
    }
  };

  const deleteGarageVehicle = async (id: string) => {
    const target = garageVehicles.find((x) => x.id === id);
    const updated = garageVehicles.filter((x) => x.id !== id);
    setGarageVehicles(updated);

    const isCurrentActive =
      id.startsWith('veh_active_') ||
      id === 'active' ||
      (target && car && car.m?.toLowerCase() === target.m?.toLowerCase()) ||
      updated.length === 0;

    if (isCurrentActive) {
      if (updated.length > 0) {
        const nextActive = updated[0];
        setCar({ b: nextActive.b, m: nextActive.m, y: nextActive.y, f: nextActive.f });
        if (typeof window !== 'undefined') {
          localStorage.setItem('cx_car', JSON.stringify({ b: nextActive.b, m: nextActive.m, y: nextActive.y, f: nextActive.f }));
        }
      } else {
        setCar(null);
        if (typeof window !== 'undefined') {
          localStorage.removeItem('cx_car');
        }
      }
    }
    showToast('Vehicle removed from garage');

    try {
      const headers = await getAuthHeaders();
      await fetch(`/api/storefront/customer/vehicles?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers,
      });
    } catch (err) {
      console.warn('Backend vehicle delete error:', err);
    }
  };

  const addToCart = (productId: number, qty = 1) => {
    const p = resolveStorefrontProductById(products, productId);
    const moq = (isWholesaleApproved && p?.b2bMoq) ? p.b2bMoq : 1;

    if (p?.isCustomProduct && typeof p.stockCount === 'number') {
      if (p.stockCount <= 0 || p.inStock === false) {
        showToast(`${p.n} is currently out of stock.`);
        return;
      }
      if (moq > p.stockCount) {
        showToast(`Only ${p.stockCount} unit(s) of ${p.n} available.`);
        return;
      }
    }

    let cappedAtMax = false;
    setCart((prev) => {
      const current = prev[productId] || 0;
      let initialQty = current === 0 ? Math.max(qty, moq) : current + qty;
      if (p?.isCustomProduct && typeof p.stockCount === 'number' && initialQty > p.stockCount) {
        initialQty = p.stockCount;
        cappedAtMax = true;
      }
      return { ...prev, [productId]: initialQty };
    });
    if (p) {
      if (cappedAtMax && typeof p.stockCount === 'number') {
        showToast(`Only ${p.stockCount} unit(s) available for ${p.n}.`);
      } else {
        showToast(`Added to cart${isWholesaleApproved ? ` (Min. ${moq} units)` : ''}`);
      }
    }
  };

  const updateCartQty = (productId: number, delta: number) => {
    const p = resolveStorefrontProductById(products, productId);
    const moq = (isWholesaleApproved && p?.b2bMoq) ? p.b2bMoq : 1;

    let hitStockLimit = false;
    setCart((prev) => {
      const current = prev[productId] || 0;
      let next = current + delta;
      if (next <= 0 || (isWholesaleApproved && next < moq && delta < 0)) {
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      }
      if (delta > 0 && p?.isCustomProduct && typeof p.stockCount === 'number' && next > p.stockCount) {
        next = Math.max(0, p.stockCount);
        hitStockLimit = true;
        if (next <= 0) {
          const copy = { ...prev };
          delete copy[productId];
          return copy;
        }
      }
      return { ...prev, [productId]: Math.max(next, moq) };
    });
    if (hitStockLimit && p && typeof p.stockCount === 'number') {
      showToast(`Only ${p.stockCount} unit(s) available for ${p.n}.`);
    }
  };

  const removeFromCart = (productId: number) => {
    setCart((prev) => {
      const copy = { ...prev };
      delete copy[productId];
      return copy;
    });
    const p = resolveStorefrontProductById(products, productId);
    if (p) showToast('Removed from cart');
  };

  const clearCart = () => {
    setCart({});
  };

  const setWorkspaceMode = useCallback((mode: 'retail' | 'wholesale') => {
    setWorkspaceModeState(mode);
    try {
      localStorage.setItem('cx_workspace_mode', mode);
    } catch {}
  }, []);

  const addToWholesaleBasket = useCallback((productId: number, qty = 1) => {
    const p = resolveStorefrontProductById(products, productId);
    const rules = p ? getWholesaleQtyRules(p) : { moq: 5, minQty: 5, packSize: 1, enforcePack: false, step: 1 };
    const moq = rules.minQty;
    const maxStock = p?.isCustomProduct && typeof p.stockCount === 'number' ? p.stockCount : null;

    if (p?.isCustomProduct && typeof p.stockCount === 'number') {
      if (p.stockCount <= 0 || p.inStock === false) {
        showToast(`${p.n} is currently out of stock.`);
        return;
      }
      if (p.stockCount < moq) {
        showToast(`Only ${p.stockCount} unit(s) available (below minimum ${moq}).`);
        return;
      }
    }

    let cappedAtMax = false;
    let finalAddedQty = qty;
    setWholesaleBasket((prev) => {
      const current = prev[productId] || 0;
      const rawNext = current === 0 ? Math.max(qty, moq) : current + qty;
      let initialQty = p ? snapWholesaleQty(p, rawNext, maxStock) : rawNext;
      if (maxStock !== null && rawNext > maxStock) {
        cappedAtMax = true;
      }
      finalAddedQty = initialQty;
      const next = { ...prev, [productId]: initialQty };
      try {
        localStorage.setItem('cx_wholesale_basket', JSON.stringify(next));
      } catch {}
      return next;
    });
    if (p) {
      if (cappedAtMax && typeof p.stockCount === 'number') {
        showToast(`Capped at ${p.stockCount} available unit(s) for ${p.n}.`);
      } else {
        showToast(`Added to Wholesale Order Basket — ${p.n} (${finalAddedQty} units)`);
      }
    }
  }, [products]);

  const updateWholesaleBasketQty = useCallback((productId: number, qty: number) => {
    const p = resolveStorefrontProductById(products, productId);
    const maxStock = p?.isCustomProduct && typeof p.stockCount === 'number' ? p.stockCount : null;
    if (maxStock !== null && qty > maxStock) {
      showToast(`Only ${maxStock} unit(s) available for ${p?.n}.`);
    }
    const cappedQty = qty <= 0 ? 0 : p ? snapWholesaleQty(p, qty, maxStock) : qty;
    setWholesaleBasket((prev) => {
      const copy = { ...prev };
      if (cappedQty <= 0) {
        delete copy[productId];
      } else {
        copy[productId] = cappedQty;
      }
      try {
        localStorage.setItem('cx_wholesale_basket', JSON.stringify(copy));
      } catch {}
      return copy;
    });
  }, [products]);

  const removeFromWholesaleBasket = useCallback((productId: number) => {
    setWholesaleBasket((prev) => {
      const copy = { ...prev };
      delete copy[productId];
      try {
        localStorage.setItem('cx_wholesale_basket', JSON.stringify(copy));
      } catch {}
      return copy;
    });
    const p = resolveStorefrontProductById(products, productId);
    if (p) showToast(`Removed from Wholesale Basket — ${p.n}`);
  }, [products]);

  const clearWholesaleBasket = useCallback(() => {
    setWholesaleBasket({});
    try {
      localStorage.removeItem('cx_wholesale_basket');
    } catch {}
  }, []);

  // Valid IDs include both lead product IDs and sibling colour variantIds
  const validProductIdSet = useMemo(() => {
    const ids = new Set<number>();
    for (const p of products) {
      ids.add(p.id);
      if (Array.isArray(p.colors)) {
        for (const c of p.colors) {
          if (typeof c.variantId === 'number' && Number.isFinite(c.variantId)) {
            ids.add(c.variantId);
          }
        }
      }
    }
    return ids;
  }, [products]);

  const wholesaleBasketCount = useMemo(() => {
    if (products.length === 0) return 0;
    return Object.entries(wholesaleBasket).reduce((sum, [idStr, q]) => {
      if (q <= 0) return sum;
      if (!validProductIdSet.has(Number(idStr))) {
        return sum;
      }
      return sum + q;
    }, 0);
  }, [wholesaleBasket, products.length, validProductIdSet]);

  const wholesaleBasketSkuCount = useMemo(() => {
    if (products.length === 0) return 0;
    return Object.entries(wholesaleBasket).filter(([idStr, q]) => {
      if (q <= 0) return false;
      return validProductIdSet.has(Number(idStr));
    }).length;
  }, [wholesaleBasket, products.length, validProductIdSet]);

  // Prune orphaned items from wholesale basket once catalog is loaded
  useEffect(() => {
    if (products.length > 0) {
      setWholesaleBasket((prev) => {
        let changed = false;
        const cleaned: Record<number, number> = {};
        for (const [idStr, qty] of Object.entries(prev)) {
          const numId = Number(idStr);
          if (qty > 0 && validProductIdSet.has(numId)) {
            cleaned[numId] = qty;
          } else {
            changed = true;
          }
        }
        if (changed) {
          try {
            if (Object.keys(cleaned).length === 0) {
              localStorage.removeItem('cx_wholesale_basket');
            } else {
              localStorage.setItem('cx_wholesale_basket', JSON.stringify(cleaned));
            }
          } catch {}
          return cleaned;
        }
        return prev;
      });
    }
  }, [products]);

  const wholesaleBasketSubtotal = useMemo(() => {
    return Object.entries(wholesaleBasket).reduce((sum, [idStr, q]) => {
      const p = resolveStorefrontProductById(products, Number(idStr));
      if (!p) return sum;
      return sum + calculateItemPriceWithOfferLimit(p, q, true).totalPrice;
    }, 0);
  }, [wholesaleBasket, products]);

  const toggleFav = (productId: number) => {
    setFav((prev) => {
      const exists = prev.includes(productId);
      const p = resolveStorefrontProductById(products, productId);
      if (exists) {
        if (p) showToast('Removed from Wishlist');
        return prev.filter((id) => id !== productId);
      } else {
        if (p) showToast('Saved to Wishlist');
        return [...prev, productId];
      }
    });
  };

  const isFav = (productId: number) => fav.includes(productId);

  const openCart = () => {
    setIsCartOpen(true);
    document.body.classList.add('lock');
  };

  const closeCart = () => {
    setIsCartOpen(false);
    if (!quickViewProduct && !isMobileMenuOpen) {
      document.body.classList.remove('lock');
    }
  };

  const openMobileMenu = () => {
    setIsMobileMenuOpen(true);
    document.body.classList.add('lock');
  };

  const closeMobileMenu = () => {
    setIsMobileMenuOpen(false);
    if (!isCartOpen && !quickViewProduct) {
      document.body.classList.remove('lock');
    }
  };

  const openQuickView = (p: Product) => {
    setQuickViewProduct(p);
    document.body.classList.add('lock');
  };

  const closeQuickView = () => {
    setQuickViewProduct(null);
    if (!isCartOpen && !isMobileMenuOpen) {
      document.body.classList.remove('lock');
    }
  };

  const openSupportModal = useCallback((options?: SupportModalOptions) => {
    setSupportModalOptions(options || null);
    setIsSupportModalOpen(true);
    document.body.classList.add('lock');
  }, []);

  const closeSupportModal = useCallback(() => {
    setIsSupportModalOpen(false);
    setSupportModalOptions(null);
    if (!isCartOpen && !isMobileMenuOpen && !quickViewProduct) {
      document.body.classList.remove('lock');
    }
  }, [isCartOpen, isMobileMenuOpen, quickViewProduct]);

  const cartCount = useMemo(() => {
    if (catalogStatus === 'loading') return 0;
    return Object.entries(cart).reduce((sum, [idStr, q]) => {
      if (q <= 0) return sum;
      if (!validProductIdSet.has(Number(idStr))) {
        return sum;
      }
      return sum + q;
    }, 0);
  }, [cart, validProductIdSet, catalogStatus]);

  // Automatically prune stale/orphaned cart & wishlist IDs from localStorage once catalog finishes loading
  useEffect(() => {
    if (!isLoaded || catalogStatus === 'loading' || catalogStatus === 'error') return;
    const validIds = validProductIdSet;

    setCart((prev) => {
      const next: Record<number, number> = {};
      let changed = false;
      for (const [idStr, qty] of Object.entries(prev)) {
        const numId = Number(idStr);
        if (qty > 0 && validIds.has(numId)) {
          next[numId] = qty;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    setFav((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [isLoaded, catalogStatus, products]);

  const cartSubtotal = useMemo(() => {
    return Object.entries(cart).reduce((total, [idStr, qty]) => {
      const p = resolveStorefrontProductById(products, Number(idStr));
      if (!p) return total;
      const priceResult = calculateItemPriceWithOfferLimit(p, qty, isWholesaleApproved);
      return total + priceResult.totalPrice;
    }, 0);
  }, [cart, products, isWholesaleApproved]);

  // Total products bought across all non-cancelled orders in customer history
  const totalProductsBought = useMemo(() => {
    return orders.reduce((sum, order) => {
      if (order.status?.toLowerCase() === 'cancelled') return sum;
      const orderProductsCount = (order.items || []).reduce(
        (itemSum, item) => itemSum + (item.quantity || 1),
        0
      );
      return sum + orderProductsCount;
    }, 0);
  }, [orders]);

  // Completed non-cancelled order count for the active logged-in user
  const userOrderCount = useMemo(() => {
    if (!user || !user.email) return 0;
    return orders.filter((order) => {
      const status = (order.status || '').toLowerCase();
      return status !== 'cancelled' && status !== 'refunded';
    }).length;
  }, [user, orders]);

  // Verified Buyer status is granted strictly to logged-in users with 3 or more completed orders
  const isVerifiedBuyer = useMemo(() => {
    return Boolean(user && user.email && userOrderCount >= 3);
  }, [user, userOrderCount]);

  return (
    <AppContext.Provider
      value={{
        products,
        categories,
        flatCategories,
        mainNavCategoryIds,
        storeSettings,
        storefrontConfig: livePreviewConfig || storeSettings?.storefront || null,
        isPreviewMode,
        setLivePreviewConfig,
        catalogStatus,
        catalogError,
        retryCatalog,
        user,
        authLoading,
        car,
        cart,
        cartCount,
        cartSubtotal,
        isVerifiedBuyer,
        totalProductsBought,
        b2bProfile,
        isWholesaleApproved,
        isWholesalePending,
        isWholesaleInquiry,
        isWholesaleRejected,
        applyForWholesale: async (applicationData: any) => {
          try {
            const headers = await getAuthHeaders();
            const res = await fetch('/api/storefront/b2b/apply', {
              method: 'POST',
              headers,
              body: JSON.stringify(applicationData),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              const friendlyError = formatUserFriendlyB2BError(
                data.error || 'Failed to submit application. Please review your details and try again.'
              );
              return { success: false, error: friendlyError };
            }
            const appliedB2b: B2BProfile = {
              status: 'PENDING',
              businessName: applicationData.businessName,
              tradeName: applicationData.tradeName,
              gstin: applicationData.gstin,
              pan: applicationData.pan,
              businessType: applicationData.businessType,
              businessAddress: applicationData.businessAddress,
              city: applicationData.city,
              state: applicationData.state,
              pincode: applicationData.pincode,
              expectedMonthlyVolume: applicationData.expectedMonthlyVolume,
              wholesaleTier: 'tier1',
              appliedAt: new Date().toISOString(),
              b2bDocuments: applicationData.b2bDocuments || undefined,
              referenceNumber:
                data.referenceNumber ||
                (applicationData.gstin
                  ? `CX-B2B-${applicationData.gstin.replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase()}`
                  : 'CX-B2B-8841'),
            };
            setB2bProfile(appliedB2b);
            try {
              localStorage.setItem('cx_b2b_profile', JSON.stringify(appliedB2b));
            } catch {}
            showToast('Wholesale application submitted for review');
            return { success: true };
          } catch (err) {
            return {
              success: false,
              error: formatUserFriendlyB2BError(err),
            };
          }
        },
        updateB2bProfile: async (updates: Partial<B2BProfile> & { name?: string; phone?: string }) => {
          try {
            setB2bProfile((prev) => {
              const next: B2BProfile = {
                status: prev?.status || 'APPROVED',
                wholesaleTier: prev?.wholesaleTier || 'tier1',
                ...prev,
                ...updates,
              };
              try {
                localStorage.setItem('cx_b2b_profile', JSON.stringify(next));
              } catch {}
              return next;
            });

            if (updates.name || updates.phone) {
              setUser((prev) => {
                if (!prev) return prev;
                const updatedUser = {
                  ...prev,
                  name: updates.name !== undefined && updates.name.trim() ? updates.name.trim() : prev.name,
                  phone: updates.phone !== undefined ? updates.phone.trim() : prev.phone,
                };
                try {
                  localStorage.setItem('cx_user_profile', JSON.stringify(updatedUser));
                } catch {}
                return updatedUser;
              });
            }

            const headers = await getAuthHeaders();
            const res = await fetch('/api/storefront/customer/profile', {
              method: 'PUT',
              headers,
              body: JSON.stringify(updates),
            });

            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              showToast(data.error || 'Saved locally.');
              return { success: true };
            }

            showToast('Business profile updated successfully');
            return { success: true };
          } catch (err) {
            console.warn('Backend business profile update error:', err);
            showToast('Business profile saved locally');
            return { success: true };
          }
        },
        refreshCustomerProfile: async () => {
          let token: string | undefined;
          try {
            const { data } = await supabase.auth.getSession();
            token = data.session?.access_token || localStorage.getItem('cx_auth_token') || undefined;
          } catch {}
          await fetchCustomerBackendProfile(token);
          const headers = await getAuthHeaders();
          const response = await loadCatalogProducts(undefined, headers);
          setProducts(response.products);
          if (Array.isArray(response.categories)) setCategories(response.categories);
          if (Array.isArray(response.flatCategories)) setFlatCategories(response.flatCategories);
          if (Array.isArray(response.mainNavCategoryIds)) setMainNavCategoryIds(response.mainNavCategoryIds);
        },
        fav,
        isCartOpen,
        isMobileMenuOpen,
        quickViewProduct,
        toastMessage,
        addresses,
        orders,
        savedPayments,
        communicationPrefs,
        gstBilling,
        login,
        loginWithEmail,
        signUpWithEmail,
        signInWithGoogle,
        logout,
        updateUserProfile,
        addAddress,
        updateAddress,
        deleteAddress,
        setPrimaryAddress,
        saveOrderToHistory,
        cancelOrder,
        addSavedPayment,
        deleteSavedPayment,
        setDefaultPayment,
        updateCommunicationPrefs,
        updateGstBilling,
        setVehicle,
        clearActiveVehicle,
        garageVehicles,
        availableVehicles,
        vehicleBrands,
        inventoryVehicles,
        inventoryModels,
        getModelsForBrand,
        addGarageVehicle,
        updateGarageVehicle,
        deleteGarageVehicle,
        addToCart,
        updateCartQty,
        removeFromCart,
        clearCart,
        toggleFav,
        isFav,
        openCart,
        closeCart,
        openMobileMenu,
        closeMobileMenu,
        openQuickView,
        closeQuickView,
        isSupportModalOpen,
        supportModalOptions,
        openSupportModal,
        closeSupportModal,
        showToast,
        coupons,
        refreshCoupons,
        workspaceMode,
        setWorkspaceMode,
        wholesaleBasket,
        wholesaleBasketCount,
        wholesaleBasketSkuCount,
        wholesaleBasketSubtotal,
        addToWholesaleBasket,
        updateWholesaleBasketQty,
        removeFromWholesaleBasket,
        clearWholesaleBasket,
        getAuthHeaders,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
