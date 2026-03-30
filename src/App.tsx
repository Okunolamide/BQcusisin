/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, Component } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  ShoppingCart, 
  Plus, 
  Minus, 
  X, 
  Star, 
  ChevronRight, 
  ChefHat, 
  Home, 
  Search as SearchIcon, 
  ClipboardList, 
  User,
  Search,
  CreditCard,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Upload,
  Link as LinkIcon,
  Edit2,
  Trash2,
  RotateCcw
} from 'lucide-react';
import { loadStripe } from '@stripe/stripe-js';
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js';
import { FoodItem, CartItem, Order } from './types';
import { FOOD_ITEMS } from './constants';
import { auth, db, storage, googleProvider, OperationType, handleFirestoreError } from './firebase';
import { 
  collection, 
  onSnapshot, 
  addDoc, 
  deleteDoc, 
  doc, 
  query, 
  orderBy,
  getDocsFromServer,
  setDoc,
  updateDoc,
  where
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import imageCompression from 'browser-image-compression';

// Initialize Stripe lazily
const getStripePromise = () => {
  const key = (import.meta as any).env.VITE_STRIPE_PUBLISHABLE_KEY;
  if (!key) {
    console.warn("VITE_STRIPE_PUBLISHABLE_KEY is missing. Stripe checkout will be disabled.");
    return null;
  }
  return loadStripe(key);
};

const stripePromise = getStripePromise();

function CheckoutForm({ amount, onSuccess, onCancel }: { amount: number; onSuccess: () => void; onCancel: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [message, setMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!stripe || !elements) return;

    setIsLoading(true);

    const { error, paymentIntent } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: window.location.origin,
      },
      redirect: 'if_required',
    });

    if (error) {
      if (error.type === "card_error" || error.type === "validation_error") {
        setMessage(error.message ?? "An unexpected error occurred.");
      } else {
        setMessage("An unexpected error occurred.");
      }
    } else if (paymentIntent && paymentIntent.status === 'succeeded') {
      onSuccess();
    }

    setIsLoading(false);
  };

  return (
    <form id="payment-form" onSubmit={handleSubmit} className="space-y-6">
      <PaymentElement id="payment-element" options={{ layout: 'tabs' }} />
      
      {message && (
        <div className="p-3 bg-red-50 border border-red-100 text-red-600 rounded-xl text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4" />
          {message}
        </div>
      )}

      <div className="flex gap-3">
        <button
          type="button"
          onClick={onCancel}
          disabled={isLoading}
          className="flex-1 py-4 border border-brand-black/10 rounded-2xl font-bold text-brand-black hover:bg-brand-gray transition-all disabled:opacity-50"
        >
          Back
        </button>
        <button
          disabled={isLoading || !stripe || !elements}
          id="submit"
          className="flex-1 bg-brand-red text-white py-4 rounded-2xl font-bold hover:opacity-90 shadow-lg shadow-brand-red/20 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {isLoading ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            `Pay ₦${amount.toFixed(2)}`
          )}
        </button>
      </div>
    </form>
  );
}

type View = 'home' | 'search' | 'orders' | 'profile' | 'admin';

export default function App() {
  const [products, setProducts] = useState<FoodItem[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState<string>('All');
  const [currentView, setCurrentView] = useState<View>('home');
  const [searchQuery, setSearchQuery] = useState('');
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [orderSuccess, setOrderSuccess] = useState(false);
  const [user, setUser] = useState<any>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);
  const [adminTab, setAdminTab] = useState<'products' | 'orders'>('products');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [imageUploadMode, setImageUploadMode] = useState<'url' | 'file'>('url');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{type: 'success' | 'error', text: string} | null>(null);

  const compressImage = async (file: File) => {
    const options = {
      maxSizeMB: 0.1,
      maxWidthOrHeight: 600,
      useWebWorker: true,
      initialQuality: 0.7
    };
    try {
      return await imageCompression(file, options);
    } catch (error) {
      console.error("Compression error:", error);
      return file;
    }
  };

  useEffect(() => {
    if (statusMessage) {
      const timer = setTimeout(() => setStatusMessage(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [statusMessage]);

  // Admin Form State
  const [newProduct, setNewProduct] = useState<Partial<FoodItem>>({
    name: '',
    description: '',
    price: 0,
    category: 'Rice',
    image: '',
    rating: 5.0,
    calories: 500
  });

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setUser(user);
      const isUserAdmin = user?.email === 'okunabd@gmail.com';
      setIsAdmin(isUserAdmin);
      setIsAuthReady(true);

      if (user) {
        // Ensure user document exists for security rules
        const userDocRef = doc(db, 'users', user.uid);
        try {
          await setDoc(userDocRef, {
            email: user.email,
            role: isUserAdmin ? 'admin' : 'user',
            lastLogin: new Date().toISOString()
          }, { merge: true });
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
        }
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!isAuthReady) return;

    const q = query(collection(db, 'products'), orderBy('name'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      if (snapshot.empty && isAdmin) {
        // Seed database if empty - ONLY if admin
        FOOD_ITEMS.forEach(async (item) => {
          const { id, ...data } = item;
          try {
            await addDoc(collection(db, 'products'), data);
          } catch (error) {
            handleFirestoreError(error, OperationType.CREATE, 'products');
          }
        });
      }
      const items = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as FoodItem[];
      setProducts(items);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'products');
    });
    return () => unsubscribe();
  }, [isAuthReady, isAdmin]);

  // Real-time Orders
  useEffect(() => {
    if (!isAuthReady || !user) return;

    let q;
    if (isAdmin) {
      // Admins see all orders
      q = query(collection(db, 'orders'), orderBy('createdAt', 'desc'));
    } else {
      // Users see only their orders
      q = query(
        collection(db, 'orders'), 
        where('userId', '==', user.uid),
        orderBy('createdAt', 'desc')
      );
    }

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const items = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as Order[];
      setOrders(items);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'orders');
    });
    return () => unsubscribe();
  }, [isAuthReady, isAdmin, user]);

  // Connection test
  useEffect(() => {
    async function testConnection() {
      try {
        await getDocsFromServer(collection(db, 'products'));
      } catch (error) {
        if (error instanceof Error && error.message.includes('the client is offline')) {
          console.error("Please check your Firebase configuration.");
        }
      }
    }
    testConnection();
  }, []);

  const categories = ['All', ...Array.from(new Set(products.map(item => item.category)))];

  const filteredItems = useMemo(() => {
    let items = products;
    if (activeCategory !== 'All') {
      items = items.filter(item => item.category === activeCategory);
    }
    if (searchQuery) {
      items = items.filter(item => 
        item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.description.toLowerCase().includes(searchQuery.toLowerCase())
      );
    }
    return items;
  }, [activeCategory, searchQuery, products]);

  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setIsUploading(true);
    try {
      let imageUrl = newProduct.image;

      if (imageUploadMode === 'file' && imageFile) {
        const compressedFile = await compressImage(imageFile);
        const storageRef = ref(storage, `products/${Date.now()}_${compressedFile.name}`);
        const snapshot = await uploadBytes(storageRef, compressedFile);
        imageUrl = await getDownloadURL(snapshot.ref);
      }

      if (editingId) {
        await updateDoc(doc(db, 'products', editingId), {
          ...newProduct,
          image: imageUrl
        });
        setEditingId(null);
        setStatusMessage({ type: 'success', text: 'Product updated successfully!' });
      } else {
        await addDoc(collection(db, 'products'), {
          ...newProduct,
          image: imageUrl
        });
        setStatusMessage({ type: 'success', text: 'Product added successfully!' });
      }

      setNewProduct({
        name: '',
        description: '',
        price: 0,
        category: 'Rice',
        image: '',
        rating: 5.0,
        calories: 500
      });
      setImageFile(null);
      setImageUploadMode('url');
    } catch (error) {
      setStatusMessage({ type: 'error', text: 'Failed to process product. Please try again.' });
      handleFirestoreError(error, editingId ? OperationType.UPDATE : OperationType.CREATE, editingId ? `products/${editingId}` : 'products');
    } finally {
      setIsUploading(false);
    }
  };

  const handleEditClick = (product: FoodItem) => {
    setEditingId(product.id);
    setNewProduct({
      name: product.name,
      description: product.description,
      price: product.price,
      category: product.category,
      image: product.image,
      rating: product.rating,
      calories: product.calories
    });
    setImageUploadMode('url');
    // Scroll to form
    const formElement = document.getElementById('admin-form');
    if (formElement) {
      formElement.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const cancelEdit = () => {
    setEditingId(null);
    setNewProduct({
      name: '',
      description: '',
      price: 0,
      category: 'Rice',
      image: '',
      rating: 5.0,
      calories: 500
    });
    setImageFile(null);
  };

  const handleDeleteProduct = async (id: string) => {
    if (!isAdmin) return;
    try {
      await deleteDoc(doc(db, 'products', id));
      setDeletingId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `products/${id}`);
    }
  };

  const handleLogin = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      console.error("Login failed", error);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
      setCurrentView('home');
    } catch (error) {
      console.error("Logout failed", error);
    }
  };

  const addToCart = (item: FoodItem) => {
    setCart(prev => {
      const existing = prev.find(i => i.id === item.id);
      if (existing) {
        return prev.map(i => i.id === item.id ? { ...i, quantity: i.quantity + 1 } : i);
      }
      return [...prev, { ...item, quantity: 1 }];
    });
  };

  const removeFromCart = (id: string) => {
    setCart(prev => prev.filter(i => i.id !== id));
  };

  const updateQuantity = (id: string, delta: number) => {
    setCart(prev => prev.map(item => {
      if (item.id === id) {
        const newQty = Math.max(1, item.quantity + delta);
        return { ...item, quantity: newQty };
      }
      return item;
    }));
  };

  const cartTotal = cart.reduce((sum, item) => sum + (item.price * item.quantity), 0);
  const cartCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  const handleCheckout = async () => {
    if (!stripePromise) {
      alert("Stripe is not configured. Please set VITE_STRIPE_PUBLISHABLE_KEY in the Secrets panel.");
      return;
    }
    try {
      const response = await fetch("/api/create-payment-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: cartTotal }),
      });
      const data = await response.json();
      setClientSecret(data.clientSecret);
      setIsCheckingOut(true);
    } catch (error) {
      console.error("Error initiating checkout:", error);
    }
  };

  const handlePaymentSuccess = async () => {
    if (!user) return;
    
    const newOrder: Omit<Order, 'id'> = {
      userId: user.uid,
      userEmail: user.email,
      items: [...cart],
      total: cartTotal,
      status: 'Pending',
      createdAt: new Date().toISOString()
    };

    try {
      await addDoc(collection(db, 'orders'), newOrder);
      setOrderSuccess(true);
      setCart([]);
      setIsCheckingOut(false);
      setClientSecret(null);
      setTimeout(() => {
        setOrderSuccess(false);
        setIsCartOpen(false);
        setCurrentView('orders');
      }, 3000);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'orders');
    }
  };

  const updateOrderStatus = async (orderId: string, status: Order['status']) => {
    if (!isAdmin) return;
    try {
      await updateDoc(doc(db, 'orders', orderId), { status });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
    }
  };

  const renderView = () => {
    switch (currentView) {
      case 'home':
        return (
          <motion.div
            key="home"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="pb-24"
          >
            {/* Hero Section */}
            <header className="relative py-12 overflow-hidden bg-brand-gray px-4 sm:px-6 lg:px-8">
              <div className="max-w-7xl mx-auto">
                <div className="grid lg:grid-cols-2 gap-8 items-center">
                  <div>
                    <div className="mb-4 inline-block px-4 py-1 bg-brand-red/10 text-brand-red rounded-full text-xs font-bold uppercase tracking-widest">
                      Where Every Bite Tells a Story
                    </div>
                    <h1 className="serif text-5xl md:text-7xl leading-[0.9] mb-4 text-brand-black">
                      Authentic <br />
                      <span className="italic text-brand-red">Smokey Jollof</span>.
                    </h1>
                    <p className="text-base text-brand-black/60 max-w-md mb-6">
                      Experience the true taste of heritage with BQ Cuisine's signature smokey jollof and stir-fry specialties.
                    </p>
                    <button className="bg-brand-red text-white px-6 py-3 rounded-full font-bold hover:opacity-90 shadow-lg shadow-brand-red/20 transition-all flex items-center gap-2">
                      Order Now <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="hidden lg:block relative aspect-square">
                    <img 
                      src="https://picsum.photos/seed/bq-smokey-jollof/1000/1000" 
                      alt="BQ Smokey Jollof" 
                      className="w-full h-full object-cover rounded-[40px] shadow-2xl"
                      referrerPolicy="no-referrer"
                    />
                  </div>
                </div>
              </div>
            </header>

            {/* Menu Section */}
            <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
              <div className="flex flex-col md:flex-row justify-between items-end mb-8 gap-4">
                <div>
                  <h2 className="serif text-3xl mb-1 text-brand-black">Signature Menu</h2>
                  <p className="text-brand-black/40 text-sm italic">Hand-picked perfection</p>
                </div>
                
                <div className="flex gap-2 overflow-x-auto pb-2 no-scrollbar w-full md:w-auto">
                  {categories.map(cat => (
                    <button
                      key={cat}
                      onClick={() => setActiveCategory(cat)}
                      className={`px-5 py-2 rounded-full whitespace-nowrap font-medium text-sm transition-all ${
                        activeCategory === cat 
                          ? 'bg-brand-red text-white shadow-md' 
                          : 'bg-white border border-brand-black/10'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {filteredItems.map((item) => (
                  <motion.div
                    layout
                    key={item.id}
                    className="group bg-white rounded-3xl overflow-hidden border border-brand-black/5 hover:shadow-xl transition-all duration-300"
                  >
                    <div className="relative aspect-[4/3] overflow-hidden">
                      <img 
                        src={item.image} 
                        alt={item.name}
                        className="w-full h-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                      <div className="absolute top-3 right-3 bg-white/90 backdrop-blur-sm px-2 py-0.5 rounded-full flex items-center gap-1 text-xs font-bold text-brand-black">
                        <Star className="w-3 h-3 fill-brand-red text-brand-red" />
                        {item.rating}
                      </div>
                    </div>
                    
                    <div className="p-5">
                      <div className="flex justify-between items-start mb-1">
                        <h3 className="serif text-xl text-brand-black">{item.name}</h3>
                        <span className="font-bold text-brand-red">₦{item.price.toFixed(2)}</span>
                      </div>
                      <p className="text-xs text-brand-black/60 mb-4 line-clamp-2">
                        {item.description}
                      </p>
                      
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold text-brand-black/40 uppercase tracking-widest">
                          {item.calories} kcal
                        </span>
                        <button 
                          onClick={() => addToCart(item)}
                          className="bg-brand-black text-white p-2.5 rounded-xl hover:bg-brand-red transition-all"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </motion.div>
                ))}
              </div>
            </section>
          </motion.div>
        );
      case 'search':
        return (
          <motion.div
            key="search"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="p-4 max-w-7xl mx-auto pb-24"
          >
            <div className="relative mb-8">
              <SearchIcon className="absolute left-4 top-1/2 -translate-y-1/2 text-brand-black/40 w-5 h-5" />
              <input 
                type="text"
                placeholder="Search for dishes, categories..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-brand-gray border-none rounded-2xl py-4 pl-12 pr-4 focus:ring-2 focus:ring-brand-red/20 outline-none"
                autoFocus
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredItems.length > 0 ? (
                filteredItems.map((item) => (
                  <div key={item.id} className="flex gap-4 p-3 bg-white rounded-2xl border border-brand-black/5">
                    <img src={item.image} className="w-20 h-20 object-cover rounded-xl" referrerPolicy="no-referrer" />
                    <div className="flex-1">
                      <h4 className="font-bold text-sm">{item.name}</h4>
                      <p className="text-xs text-brand-black/60 mb-2">₦{item.price.toFixed(2)}</p>
                      <button 
                        onClick={() => addToCart(item)}
                        className="text-brand-red text-xs font-bold flex items-center gap-1"
                      >
                        <Plus className="w-3 h-3" /> Add to cart
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="col-span-full py-20 text-center">
                  <p className="text-brand-black/40">No results found for "{searchQuery}"</p>
                </div>
              )}
            </div>
          </motion.div>
        );
      case 'orders':
        return (
          <motion.div
            key="orders"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="p-6 max-w-7xl mx-auto pb-24"
          >
            <h2 className="serif text-3xl mb-8 text-brand-black">Your Orders</h2>
            {orders.length === 0 ? (
              <div className="text-center py-20">
                <div className="w-20 h-20 bg-brand-gray rounded-full flex items-center justify-center mx-auto mb-6">
                  <ClipboardList className="w-10 h-10 text-brand-black/20" />
                </div>
                <h3 className="serif text-2xl mb-2">No Active Orders</h3>
                <p className="text-brand-black/40 mb-8">You haven't placed any orders yet.</p>
                <button 
                  onClick={() => setCurrentView('home')}
                  className="bg-brand-red text-white px-8 py-3 rounded-full font-bold"
                >
                  Start Ordering
                </button>
              </div>
            ) : (
              <div className="space-y-6">
                {orders.map(order => (
                  <div key={order.id} className="bg-white p-6 rounded-3xl border border-brand-black/5 shadow-sm">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40">Order ID: {order.id.slice(0, 8)}</p>
                        <p className="text-xs text-brand-black/60">{new Date(order.createdAt).toLocaleString()}</p>
                      </div>
                      <span className={`px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest ${
                        order.status === 'Delivered' ? 'bg-green-100 text-green-600' :
                        order.status === 'Cancelled' ? 'bg-red-100 text-brand-red' :
                        'bg-brand-red/10 text-brand-red'
                      }`}>
                        {order.status}
                      </span>
                    </div>
                    <div className="space-y-3 mb-4">
                      {order.items.map((item, idx) => (
                        <div key={idx} className="flex justify-between text-sm">
                          <span className="text-brand-black/60">{item.quantity}x {item.name}</span>
                          <span className="font-bold text-brand-black">₦{(item.price * item.quantity).toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                    <div className="pt-4 border-t border-brand-black/5 flex justify-between items-center">
                      <span className="font-bold text-brand-black">Total</span>
                      <span className="text-lg font-bold text-brand-red">₦{order.total.toFixed(2)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        );
      case 'profile':
        return (
          <motion.div
            key="profile"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="p-6 max-w-7xl mx-auto pb-24"
          >
            <div className="flex items-center gap-4 mb-12">
              <div className="w-20 h-20 bg-brand-red rounded-full flex items-center justify-center text-white text-3xl font-black overflow-hidden">
                {user?.photoURL ? (
                  <img src={user.photoURL} alt={user.displayName} className="w-full h-full object-cover" />
                ) : (
                  'BQ'
                )}
              </div>
              <div>
                <h2 className="text-2xl font-bold">{user?.displayName || 'Guest User'}</h2>
                <p className="text-brand-black/40 text-sm">{user?.email || 'Sign in to manage your account'}</p>
              </div>
            </div>

            <div className="space-y-2">
              {!user ? (
                <button 
                  onClick={handleLogin}
                  className="w-full p-4 bg-brand-red text-white rounded-2xl font-bold shadow-lg shadow-brand-red/20"
                >
                  Sign In with Google
                </button>
              ) : (
                <>
                  {isAdmin && (
                    <button 
                      onClick={() => setCurrentView('admin')}
                      className="w-full flex justify-between items-center p-4 bg-brand-black text-white rounded-2xl hover:opacity-90 transition-colors"
                    >
                      <div className="flex items-center gap-3">
                        <ChefHat className="w-5 h-5" />
                        <span className="font-bold">Admin Dashboard</span>
                      </div>
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  )}
                  {['Account Settings', 'Payment Methods', 'Delivery Addresses', 'Notifications', 'Help & Support'].map(item => (
                    <button key={item} className="w-full flex justify-between items-center p-4 bg-brand-gray rounded-2xl hover:bg-brand-red/5 transition-colors">
                      <span className="font-medium">{item}</span>
                      <ChevronRight className="w-4 h-4 text-brand-black/20" />
                    </button>
                  ))}
                  <button onClick={handleLogout} className="w-full p-4 text-brand-red font-bold mt-8">Sign Out</button>
                </>
              )}
            </div>
          </motion.div>
        );
      case 'admin':
        return (
          <motion.div
            key="admin"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="p-6 max-w-7xl mx-auto pb-24"
          >
            <div className="flex items-center justify-between mb-8">
              <h2 className="serif text-3xl text-brand-black">Admin Dashboard</h2>
              <button 
                onClick={() => setCurrentView('profile')}
                className="text-brand-black/40 font-bold hover:text-brand-black"
              >
                Back to Profile
              </button>
            </div>

            {/* Admin Tabs */}
            <div className="flex gap-4 mb-8 bg-brand-gray p-1 rounded-2xl w-fit">
              <button 
                onClick={() => setAdminTab('products')}
                className={`px-6 py-2.5 rounded-xl font-bold text-sm transition-all ${
                  adminTab === 'products' ? 'bg-white text-brand-red shadow-sm' : 'text-brand-black/40'
                }`}
              >
                Products
              </button>
              <button 
                onClick={() => setAdminTab('orders')}
                className={`px-6 py-2.5 rounded-xl font-bold text-sm transition-all ${
                  adminTab === 'orders' ? 'bg-white text-brand-red shadow-sm' : 'text-brand-black/40'
                }`}
              >
                Orders
              </button>
            </div>

            {adminTab === 'products' ? (
              <>
                {/* Add/Edit Product Form */}
                <div id="admin-form" className="bg-white p-6 rounded-3xl border border-brand-black/5 mb-12 shadow-sm">
                  <div className="flex justify-between items-center mb-6">
                    <h3 className="font-bold text-lg flex items-center gap-2 text-brand-red">
                      {editingId ? <Edit2 className="w-5 h-5" /> : <Plus className="w-5 h-5" />} 
                      {editingId ? 'Edit Product' : 'Add New Product'}
                    </h3>
                    {editingId && (
                      <button 
                        onClick={cancelEdit}
                        className="text-xs font-bold text-brand-black/40 hover:text-brand-red flex items-center gap-1 transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" /> Cancel Edit
                      </button>
                    )}
                  </div>
                  <form onSubmit={handleAddProduct} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40">Product Name</label>
                      <input 
                        required
                        type="text"
                        value={newProduct.name}
                        onChange={e => setNewProduct({...newProduct, name: e.target.value})}
                        className="w-full bg-brand-gray border-none rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-brand-red/20"
                        placeholder="e.g. Smokey Jollof"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40">Price (₦)</label>
                      <input 
                        required
                        type="number"
                        step="0.01"
                        value={isNaN(newProduct.price as number) ? '' : newProduct.price}
                        onChange={e => {
                          const val = e.target.value === '' ? 0 : parseFloat(e.target.value);
                          setNewProduct({...newProduct, price: val});
                        }}
                        className="w-full bg-brand-gray border-none rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-brand-red/20"
                      />
                    </div>
                    <div className="space-y-1 md:col-span-2">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40">Description</label>
                      <textarea 
                        required
                        value={newProduct.description}
                        onChange={e => setNewProduct({...newProduct, description: e.target.value})}
                        className="w-full bg-brand-gray border-none rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-brand-red/20 h-24 resize-none"
                        placeholder="Describe the dish..."
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40">Category</label>
                      <select 
                        value={newProduct.category}
                        onChange={e => setNewProduct({...newProduct, category: e.target.value as any})}
                        className="w-full bg-brand-gray border-none rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-brand-red/20"
                      >
                        {['Rice', 'Pasta', 'Appetizer', 'Main Course', 'Dessert', 'Beverage', 'Salad', 'Snacks', 'Sides', 'Drinks'].map(cat => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40 flex justify-between">
                        Image
                        <div className="flex gap-2">
                          <button 
                            type="button"
                            onClick={() => setImageUploadMode('url')}
                            className={`hover:text-brand-red transition-colors ${imageUploadMode === 'url' ? 'text-brand-red' : ''}`}
                          >
                            <LinkIcon className="w-3 h-3" />
                          </button>
                          <button 
                            type="button"
                            onClick={() => setImageUploadMode('file')}
                            className={`hover:text-brand-red transition-colors ${imageUploadMode === 'file' ? 'text-brand-red' : ''}`}
                          >
                            <Upload className="w-3 h-3" />
                          </button>
                        </div>
                      </label>
                      {imageUploadMode === 'url' ? (
                        <input 
                          required
                          type="url"
                          value={newProduct.image}
                          onChange={e => setNewProduct({...newProduct, image: e.target.value})}
                          className="w-full bg-brand-gray border-none rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-brand-red/20"
                          placeholder="https://..."
                        />
                      ) : (
                        <div className="relative">
                          <input 
                            required={!newProduct.image}
                            type="file"
                            accept="image/png, image/jpeg"
                            onChange={e => setImageFile(e.target.files?.[0] || null)}
                            className="w-full bg-brand-gray border-none rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-brand-red/20 text-xs"
                          />
                        </div>
                      )}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40">Calories</label>
                      <input 
                        type="number"
                        value={isNaN(newProduct.calories as number) ? '' : newProduct.calories}
                        onChange={e => {
                          const val = e.target.value === '' ? 0 : parseInt(e.target.value);
                          setNewProduct({...newProduct, calories: val});
                        }}
                        className="w-full bg-brand-gray border-none rounded-xl py-3 px-4 outline-none focus:ring-2 focus:ring-brand-red/20"
                      />
                    </div>
                    <div className="md:col-span-2 pt-4">
                      <button 
                        type="submit"
                        disabled={isUploading}
                        className="w-full bg-brand-red text-white py-4 rounded-2xl font-bold shadow-lg shadow-brand-red/20 hover:opacity-90 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                      >
                        {isUploading ? (
                          <>
                            <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            {editingId ? 'Updating...' : 'Adding...'}
                          </>
                        ) : (
                          <>
                            {editingId ? <Edit2 className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                            {editingId ? 'Update Product' : 'Add Product to Menu'}
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                </div>

                {/* Status Message */}
                <AnimatePresence>
                  {statusMessage && (
                    <motion.div 
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 20 }}
                      className={`fixed bottom-24 left-1/2 -translate-x-1/2 z-50 px-6 py-3 rounded-2xl shadow-xl font-bold flex items-center gap-2 ${
                        statusMessage.type === 'success' ? 'bg-green-500 text-white' : 'bg-brand-red text-white'
                      }`}
                    >
                      {statusMessage.type === 'success' ? <CheckCircle2 className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
                      {statusMessage.text}
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Product List */}
                <div className="space-y-4">
                  <h3 className="font-bold text-lg mb-4 text-brand-black">Current Menu Items ({products.length})</h3>
                  {products.map(product => (
                    <div key={product.id} className="flex items-center gap-4 p-4 bg-white rounded-2xl border border-brand-black/5 shadow-sm group">
                      <img src={product.image} className="w-16 h-16 object-cover rounded-xl" referrerPolicy="no-referrer" />
                      <div className="flex-1">
                        <h4 className="font-bold text-brand-black">{product.name}</h4>
                        <p className="text-xs text-brand-black/40">{product.category} • ₦{product.price.toFixed(2)}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button 
                          onClick={() => handleEditClick(product)}
                          className="p-3 text-brand-black/20 hover:text-brand-red hover:bg-brand-red/5 rounded-xl transition-all"
                        >
                          <Edit2 className="w-5 h-5" />
                        </button>
                        {deletingId === product.id ? (
                          <div className="flex gap-1">
                            <button 
                              onClick={() => handleDeleteProduct(product.id)}
                              className="px-3 py-2 bg-brand-red text-white text-[10px] font-bold uppercase tracking-widest rounded-xl shadow-sm"
                            >
                              Confirm
                            </button>
                            <button 
                              onClick={() => setDeletingId(null)}
                              className="px-3 py-2 bg-brand-gray text-brand-black/40 text-[10px] font-bold uppercase tracking-widest rounded-xl"
                            >
                              No
                            </button>
                          </div>
                        ) : (
                          <button 
                            onClick={() => setDeletingId(product.id)}
                            className="p-3 text-brand-black/20 hover:text-brand-red hover:bg-brand-red/5 rounded-xl transition-all"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="space-y-6">
                <h3 className="font-bold text-lg mb-4 text-brand-black">All Customer Orders ({orders.length})</h3>
                {orders.length === 0 ? (
                  <div className="text-center py-20 bg-white rounded-3xl border border-brand-black/5">
                    <p className="text-brand-black/40">No orders found.</p>
                  </div>
                ) : (
                  orders.map(order => (
                    <div key={order.id} className="bg-white p-6 rounded-3xl border border-brand-black/5 shadow-sm">
                      <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-widest text-brand-black/40 mb-1">Order #{order.id.slice(0, 8)}</p>
                          <p className="font-bold text-brand-black">{order.userEmail}</p>
                          <p className="text-xs text-brand-black/40">{new Date(order.createdAt).toLocaleString()}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <select 
                            value={order.status}
                            onChange={(e) => updateOrderStatus(order.id, e.target.value as Order['status'])}
                            className={`px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-widest outline-none border-none focus:ring-2 focus:ring-brand-red/20 ${
                              order.status === 'Delivered' ? 'bg-green-100 text-green-600' :
                              order.status === 'Cancelled' ? 'bg-red-100 text-brand-red' :
                              'bg-brand-red/10 text-brand-red'
                            }`}
                          >
                            {['Pending', 'Preparing', 'Out for Delivery', 'Delivered', 'Cancelled'].map(status => (
                              <option key={status} value={status}>{status}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                      
                      <div className="bg-brand-gray/50 rounded-2xl p-4 mb-4">
                        {order.items.map((item, idx) => (
                          <div key={idx} className="flex justify-between text-sm py-1">
                            <span className="text-brand-black/60">{item.quantity}x {item.name}</span>
                            <span className="font-bold text-brand-black">₦{(item.price * item.quantity).toFixed(2)}</span>
                          </div>
                        ))}
                        <div className="mt-3 pt-3 border-t border-brand-black/5 flex justify-between items-center">
                          <span className="font-bold text-brand-black">Total Amount</span>
                          <span className="text-lg font-bold text-brand-red">₦{order.total.toFixed(2)}</span>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </motion.div>
        );
    }
  };

  return (
    <div className="min-h-screen bg-brand-white">
      {/* Top Header */}
      <nav className="sticky top-0 z-40 bg-white/90 backdrop-blur-md border-b border-brand-black/5">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-20">
            <div className="flex flex-col items-center cursor-pointer" onClick={() => setCurrentView('home')}>
              <div className="flex items-end gap-0.5">
                <span className="text-3xl font-black text-brand-red leading-none">BQ</span>
                <ChefHat className="w-6 h-6 text-brand-black -mb-0.5 -ml-1.5" />
              </div>
              <span className="script text-xl text-brand-red -mt-1.5">Cuisine</span>
            </div>
            
            <button 
              onClick={() => setIsCartOpen(true)}
              className="relative p-2.5 hover:bg-brand-black/5 rounded-full transition-colors"
            >
              <ShoppingCart className="w-6 h-6 text-brand-black" />
              {cartCount > 0 && (
                <span className="absolute top-0.5 right-0.5 bg-brand-red text-white text-[9px] font-bold w-4.5 h-4.5 flex items-center justify-center rounded-full">
                  {cartCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </nav>

      {/* Main Content Area */}
      <AnimatePresence mode="wait">
        {renderView()}
      </AnimatePresence>

      {/* Bottom Navigation (Mobile Only) */}
      <div className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-brand-black/5 px-6 py-4 flex justify-between items-center z-40 shadow-[0_-4px_10px_rgba(0,0,0,0.02)]">
        {[
          { id: 'home', icon: Home, label: 'Home' },
          { id: 'search', icon: SearchIcon, label: 'Search' },
          { id: 'orders', icon: ClipboardList, label: 'Orders' },
          { id: 'profile', icon: User, label: 'Profile' }
        ].map(item => (
          <button 
            key={item.id}
            onClick={() => setCurrentView(item.id as View)}
            className={`flex flex-col items-center gap-1 transition-colors ${
              currentView === item.id ? 'text-brand-red' : 'text-brand-black/40'
            }`}
          >
            <item.icon className="w-6 h-6" />
            <span className="text-[10px] font-bold uppercase tracking-wider">{item.label}</span>
          </button>
        ))}
      </div>

      {/* Desktop Navigation (Sidebar/Inline) */}
      <div className="hidden md:block fixed left-8 top-1/2 -translate-y-1/2 space-y-8 z-40">
        {[
          { id: 'home', icon: Home },
          { id: 'search', icon: SearchIcon },
          { id: 'orders', icon: ClipboardList },
          { id: 'profile', icon: User }
        ].map(item => (
          <button 
            key={item.id}
            onClick={() => setCurrentView(item.id as View)}
            className={`p-4 rounded-2xl transition-all ${
              currentView === item.id 
                ? 'bg-brand-red text-white shadow-lg shadow-brand-red/20' 
                : 'bg-white text-brand-black/40 hover:text-brand-black border border-brand-black/5'
            }`}
          >
            <item.icon className="w-6 h-6" />
          </button>
        ))}
      </div>

      {/* Cart Drawer Overlay */}
      <AnimatePresence>
        {isCartOpen && (
          <>
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsCartOpen(false)}
              className="fixed inset-0 bg-brand-black/40 backdrop-blur-sm z-50"
            />
            <motion.div 
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed right-0 top-0 h-full w-full max-w-md bg-white z-50 shadow-2xl flex flex-col"
            >
              <div className="p-6 border-b border-brand-black/5 flex justify-between items-center">
                <div className="flex flex-col">
                  <span className="serif text-3xl text-brand-black">Your Order</span>
                  <span className="text-xs text-brand-red font-bold uppercase tracking-widest">BQ Cuisine</span>
                </div>
                <button 
                  onClick={() => setIsCartOpen(false)}
                  className="p-2 hover:bg-brand-black/5 rounded-full"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-6 space-y-6">
                {orderSuccess ? (
                  <div className="h-full flex flex-col items-center justify-center text-center space-y-4">
                    <motion.div
                      initial={{ scale: 0 }}
                      animate={{ scale: 1 }}
                      className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center"
                    >
                      <CheckCircle2 className="w-10 h-10 text-green-600" />
                    </motion.div>
                    <h3 className="serif text-2xl text-brand-black">Order Placed!</h3>
                    <p className="text-brand-black/40">Your delicious meal is being prepared. Redirecting to your orders...</p>
                  </div>
                ) : isCheckingOut && clientSecret && stripePromise ? (
                  <div className="space-y-6">
                    <div className="flex items-center gap-3 mb-6">
                      <CreditCard className="w-6 h-6 text-brand-red" />
                      <h3 className="serif text-2xl text-brand-black">Payment</h3>
                    </div>
                    <Elements stripe={stripePromise} options={{ clientSecret }}>
                      <CheckoutForm 
                        amount={cartTotal} 
                        onSuccess={handlePaymentSuccess}
                        onCancel={() => setIsCheckingOut(false)}
                      />
                    </Elements>
                  </div>
                ) : isCheckingOut && clientSecret && !stripePromise ? (
                  <div className="h-full flex flex-col items-center justify-center text-center space-y-4">
                    <AlertCircle className="w-10 h-10 text-brand-red" />
                    <p className="text-brand-black/60">Stripe is not properly configured. Please check your API keys.</p>
                    <button 
                      onClick={() => setIsCheckingOut(false)}
                      className="text-brand-red font-bold underline"
                    >
                      Return to Cart
                    </button>
                  </div>
                ) : cart.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center space-y-4">
                    <div className="w-20 h-20 bg-brand-gray rounded-full flex items-center justify-center">
                      <ShoppingCart className="w-10 h-10 text-brand-black/20" />
                    </div>
                    <p className="text-brand-black/40">Your cart is empty.</p>
                    <button 
                      onClick={() => setIsCartOpen(false)}
                      className="text-brand-red font-bold underline underline-offset-4"
                    >
                      Explore BQ Menu
                    </button>
                  </div>
                ) : (
                  cart.map((item) => (
                    <div key={item.id} className="flex gap-4">
                      <img 
                        src={item.image} 
                        alt={item.name} 
                        className="w-20 h-20 object-cover rounded-2xl shadow-sm"
                        referrerPolicy="no-referrer"
                      />
                      <div className="flex-1">
                        <div className="flex justify-between mb-1">
                          <h4 className="font-bold text-brand-black">{item.name}</h4>
                          <button 
                            onClick={() => removeFromCart(item.id)}
                            className="text-brand-black/30 hover:text-brand-red"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        <p className="text-sm text-brand-red font-bold mb-3">₦{item.price.toFixed(2)}</p>
                        <div className="flex items-center gap-3">
                          <button 
                            onClick={() => updateQuantity(item.id, -1)}
                            className="w-8 h-8 border border-brand-black/10 rounded-full flex items-center justify-center hover:bg-brand-black/5"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <span className="text-sm font-bold">{item.quantity}</span>
                          <button 
                            onClick={() => updateQuantity(item.id, 1)}
                            className="w-8 h-8 border border-brand-black/10 rounded-full flex items-center justify-center hover:bg-brand-black/5"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {cart.length > 0 && !isCheckingOut && !orderSuccess && (
                <div className="p-6 bg-brand-gray border-t border-brand-black/5 space-y-4">
                  <div className="flex justify-between text-brand-black/60 font-medium">
                    <span>Subtotal</span>
                    <span>₦{cartTotal.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-brand-black/60 font-medium">
                    <span>Delivery</span>
                    <span className="text-green-600">Free</span>
                  </div>
                  <div className="flex justify-between text-2xl serif pt-2 border-t border-brand-black/10 text-brand-black">
                    <span>Total</span>
                    <span className="text-brand-red font-bold">₦{cartTotal.toFixed(2)}</span>
                  </div>
                  <button 
                    onClick={handleCheckout}
                    className="w-full bg-brand-red text-white py-4 rounded-2xl font-bold hover:opacity-90 shadow-lg shadow-brand-red/20 transition-all mt-4"
                  >
                    Checkout
                  </button>
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
