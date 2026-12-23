let show l = print_endline (String.concat " " (List.map string_of_int l))
let add3 a b c = 100 * a + 10 * b + c
let f = add3 1
let g = f 2
let pick b = if b then fst else snd
let () = show [g 3; f 4 5; pick true (6, 7)]; show (List.map (add3 0 1) [1; 2])
let compose f g x = f (g x)
let () = show [compose (fun x y -> x - y) succ 1 10]
let p n = print_int n; n
let _ = (p 1, p 2)
let sum a b = a + b
let _ = sum (p 3) (p 4) + p 5
let _ = [p 1; p 2; p 3]
let _ = p 6 :: [p 7]
let () = print_newline ()
let make n =
  let rec even i = i = 0 || odd (i - 1) and odd i = i <> 0 && even (i - 1) in
  fun k -> let m = n + k in fun () -> Printf.printf "%b %b %d %d\n" (even m) (odd m) n k
let () = make 3 4 ()
let fs = ref []
let () = for i = 1 to 3 do fs := (fun () -> i) :: !fs done; show (List.map (fun f -> f ()) !fs)
exception Found of int
let find p l = try List.iter (fun x -> if p x then raise (Found x)) l; -1 with Found x -> x
let safe f = try f () with Division_by_zero -> 0 | Failure m when m = "no" -> 1
let () = show [ (let a = 10 in a + find (fun x -> x > 2) [1; 2; 3; 4]); safe (fun () -> 1 / 0);
  safe (fun () -> failwith "no"); (try safe (fun () -> failwith "other") with Failure m -> String.length m) ]
let h = function
  | (0, x) | (x, 0) when x > 5 -> x
  | (a, _) when a < 0 -> let b = a * 2 in b
  | (_, y) as p -> fst p + y
let () = show (List.map h [(0, 9); (7, 0); (0, 1); (-3, 1); (1, 2)])
let () = show (List.map snd (List.stable_sort (fun (a, _) (b, _) -> compare a b) [(3, 1); (1, 2); (3, 3); (2, 4); (1, 5)]))
let () = show (List.sort_uniq compare [5; 1; 5; 3; 1; 9; 3])
let a = [| 5; 2; 9; 1 |]
let () = Array.sort (fun x y -> compare y x) a; show (Array.to_list a)
type t = A | B of int | C of t * t
let () = show (List.map (fun (x, y) -> compare x y) [(A, B 1); (B 2, B 1); (C (A, B 1), C (A, B 2)); (C (A, A), B 9); (A, A)])
let () = show [compare [1; 2] [1; 2; 0]; compare "ab" "b"; compare (1, "z") (1, "a"); compare [| 9 |] [| 1; 1 |]; compare nan 1.0]
let () = List.iter (fun f -> print_string (f 3); print_char ' ') [string_of_int; (fun x -> String.make x '*'); Printf.sprintf "%04d"]; print_newline ()
let rec down n = if n = 0 then raise Not_found else (try down (n - 1) with Exit -> 0) + 1
let () = print_endline (try string_of_int (down 1000) with Not_found -> "not found")
let () = show (List.fold_right (fun x acc -> x :: List.rev acc) [1; 2; 3; 4] [])
let () = for i = 3 downto 1 do print_int i done; let i = ref 0 in while !i < 3 do incr i; print_int !i done; print_newline ()
let () = 5 |> (fun x -> x + 1) |> string_of_int |> print_endline; print_endline @@ string_of_int @@ 7
